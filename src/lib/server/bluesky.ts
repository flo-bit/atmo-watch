import {
	blueskyPostToPostData,
	hasModerationLabel,
	type BlueskyPostView,
	type PostData
} from '@atmo-dev/kit';
import { activeHiddenSql } from '@atmo-dev/contrail';
import {
	isCanonicalResourceUri,
	isDid,
	parseCanonicalResourceUri,
	isCid
} from '@atcute/lexicons/syntax';
import { hasScopes } from '@svelte-atproto/oauth/permissions';
import { env } from '$env/dynamic/private';
import { atproto } from '$lib/atproto';
import {
	appview,
	readScopes,
	likeScope,
	replyScope,
	type SkyPage,
	type SkyReview,
	type Conversation
} from '$lib/bluesky';
import { getFollowedDids } from '$lib/home-signed-in.server';
import { fillMissingPosters } from '$lib/tmdb-posters.server';
import { ensureInit } from './contrail/runtime';
import { rankedMentions, selectMentions, type Mention } from './mentions';

export type Context = { db: D1Database; did: string; locals: App.Locals };
type Threadgate = { record?: { hiddenReplies?: string[] } };
type View = BlueskyPostView & {
	threadgate?: Threadgate;
	cid: string;
	viewer?: { like?: string; replyDisabled?: boolean };
	record?: { reply?: unknown };
};
type Thread = { post?: View; replies?: Thread[] };
type Method = 'app.bsky.feed.getPosts' | 'app.bsky.feed.getPostThread';
async function read<T>(
	locals: App.Locals | null,
	method: Method,
	params: Record<string, string | string[] | number>
): Promise<T> {
	const signal = AbortSignal.timeout(3500);
	if (locals?.did) {
		// The app's Atcute registry only includes Watch and repository types. Never
		// retry a personalized request anonymously, even on an expired grant.
		if (!locals.client) throw new Error('Missing client');
		const client = locals.client as unknown as {
			get(name: Method, options: object): Promise<{ ok: boolean; data: T }>;
		};
		const response = await client.get(method, {
			params,
			signal,
			headers: { 'atproto-proxy': appview }
		});
		if (!response.ok) throw new Error('Unavailable');
		return response.data;
	}
	const url = new URL(`https://public.api.bsky.app/xrpc/${method}`);
	for (const [key, value] of Object.entries(params))
		for (const item of [value].flat()) url.searchParams.append(key, String(item));
	const response = await fetch(url, { signal });
	if (!response.ok) throw new Error('Unavailable');
	return response.json() as Promise<T>;
}
async function grants(locals: App.Locals) {
	if (!locals.did) return { read: true, like: false, reply: false };
	const permissions = await atproto.api.getPermissions();
	const allowed = (scope: string) =>
		permissions?.did === locals.did && hasScopes(permissions.grantedScope, scope);
	return { read: allowed(readScopes), like: allowed(likeScope), reply: allowed(replyScope) };
}
let listCache: { uri: string; expires: number; members: Set<string> } | undefined;
// Worker I/O promises belong to the initiating request. Coalesce callers
// within it; other requests omit labels while a refresh is in flight.
const listPending = new WeakMap<App.Locals, { uri: string; work: Promise<Set<string>> }>();
let refreshing: { uri: string; until: number } | undefined;
async function critics(locals: App.Locals) {
	const uri = env.BLUESKY_CRITIC_LIST;
	if (
		!isCanonicalResourceUri(uri) ||
		parseCanonicalResourceUri(uri).collection !== 'app.bsky.graph.list'
	)
		return new Set<string>();
	if (listCache?.uri === uri && listCache.expires > Date.now()) return listCache.members;
	const pending = listPending.get(locals);
	if (pending?.uri === uri) return pending.work;
	if (refreshing?.uri === uri && refreshing.until > Date.now()) return new Set<string>();
	const refresh = (refreshing = { uri, until: Date.now() + 3000 });
	const work = fetchCritics(uri)
		.then(
			(members) => ({ members, ttl: 600000 }),
			() => ({ members: new Set<string>(), ttl: 60000 })
		)
		.then(({ members, ttl }) => {
			if (refreshing === refresh) {
				listCache = { uri, expires: Date.now() + ttl, members };
				refreshing = undefined;
			}
			listPending.delete(locals);
			return members;
		});
	listPending.set(locals, { uri, work });
	return work;
}
async function fetchCritics(uri: string) {
	const members = new Set<string>();
	const url = new URL('https://public.api.bsky.app/xrpc/app.bsky.graph.getList');
	url.searchParams.set('list', uri);
	url.searchParams.set('limit', '100');
	const signal = AbortSignal.timeout(2500);
	for (let page = 0; page < 5; page++) {
		const res = await fetch(url, { signal });
		if (!res.ok) throw new Error('List unavailable');
		const body = (await res.json()) as {
			list: { uri: string; purpose: string };
			items: { subject: { did: string } }[];
			cursor?: string;
		};
		if (body.list.uri !== uri || body.list.purpose !== 'app.bsky.graph.defs#curatelist')
			throw new Error('Invalid curation list');
		for (const item of body.items) if (isDid(item.subject.did)) members.add(item.subject.did);
		if (!body.cursor) break;
		url.searchParams.set('cursor', body.cursor);
	}
	return members;
}
// Collect nested quote authors too. A hidden reply hides its entire subtree.
export function unsafe(value: unknown, hidden: Set<string>, depth = 0): boolean {
	if (!value || typeof value !== 'object') return false;
	if (depth > 14) return true;
	const obj = value as Record<string, unknown>;
	if (
		obj.muted ||
		obj.mutedByList ||
		obj.blocking ||
		obj.blockedBy ||
		obj.blockingByList ||
		obj.hidden ||
		obj.$type === 'app.bsky.feed.defs#blockedPost'
	)
		return true;
	if (typeof obj.did === 'string' && hidden.has(obj.did)) return true;
	if (typeof obj.uri === 'string' && (hidden.has(obj.uri) || hidden.has(`${obj.uri}#${obj.cid}`)))
		return true;
	return Object.values(obj).some((child) => unsafe(child, hidden, depth + 1));
}
async function hiddenSubjects(db: D1Database, views: View[]) {
	const subjects = new Set<string>();
	function collect(value: unknown, depth = 0) {
		if (!value || typeof value !== 'object' || depth > 14) return;
		const obj = value as Record<string, unknown>;
		if (isDid(obj.did)) subjects.add(obj.did);
		if (isCanonicalResourceUri(obj.uri)) subjects.add(obj.uri);
		for (const child of Object.values(obj)) collect(child, depth + 1);
	}
	for (const view of views) collect(view);
	const { results } = await db
		.prepare(
			`SELECT subject,cid FROM moderation_hidden WHERE subject IN (SELECT value FROM json_each(?)) AND ${activeHiddenSql()}`
		)
		.bind(JSON.stringify([...subjects]))
		.all<{ subject: string; cid: string }>();
	return new Set(results.map((r) => (r.cid ? `${r.subject}#${r.cid}` : r.subject)));
}
export function visible(view: View, hidden: Set<string>, mention?: Mention) {
	if (
		!isCanonicalResourceUri(view.uri) ||
		!isCid(view.cid) ||
		!view.author ||
		typeof view.record?.text !== 'string' ||
		(!view.record.text && !view.embed) ||
		hasModerationLabel(view) ||
		unsafe(view, hidden)
	)
		return false;
	const { repo, collection } = parseCanonicalResourceUri(view.uri);
	return (
		collection === 'app.bsky.feed.post' &&
		repo === view.author.did &&
		(!mention ||
			(!view.record.reply &&
				view.uri === mention.subject.uri &&
				view.cid === mention.subject.cid &&
				view.author.did === mention.author &&
				view.record.createdAt === mention.subjectCreatedAt))
	);
}
// The scheduled refresh has no account, client, or permission fallback. Only
// counts for the requested, currently visible revisions leave this function.
export async function publicEngagement(db: D1Database, rows: Mention[]) {
	const { posts } = await read<{ posts: View[] }>(null, 'app.bsky.feed.getPosts', {
		uris: rows.map((r) => r.subject.uri)
	});
	if (!Array.isArray(posts) || posts.length > rows.length)
		throw new Error('Invalid public post batch');
	const hidden = await hiddenSubjects(db, posts);
	const byUri = new Map(posts.map((view) => [view.uri, view]));
	return rows.map((row) => {
		const view = byUri.get(row.subject.uri);
		if (!view || !visible(view, hidden, row)) return;
		return (view.likeCount ?? 0) + 2 * (view.replyCount ?? 0) + 3 * (view.repostCount ?? 0);
	});
}
function card(view: View, row: Mention, list: Set<string>): SkyReview {
	return {
		uri: view.uri,
		createdAt: row.subjectCreatedAt,
		post: blueskyPostToPostData(view),
		containsSpoilers: row.containsSpoilers,
		critic: list.has(row.author),
		media: { creativeWorkType: 'movie', tmdbId: row.tmdbId, title: '', poster: null }
	};
}
export function estimate(scores: (number | undefined)[]) {
	const known = scores.filter((s): s is number => s !== undefined);
	if (known.length < 10) return;
	const positive = known.filter((s) => s > 20).length,
		negative = known.filter((s) => s < -20).length;
	return { positive, negative, mixed: known.length - positive - negative };
}
// Only anonymous public counts. Never cache views, memberships of follows, or viewer results.
const ranking = new Map<string, { likes: number; expires: number }>();
function popular(reviews: SkyReview[], anonymous: boolean) {
	const scores = new Map<string, number>();
	for (const r of reviews) {
		let likes = r.post.likeCount ?? 0;
		if (anonymous) {
			const cached = ranking.get(r.uri);
			if (cached && cached.expires > Date.now()) likes = cached.likes;
			else {
				if (ranking.size >= 1000) ranking.delete(ranking.keys().next().value!);
				ranking.set(r.uri, { likes, expires: Date.now() + 60000 });
			}
		}
		scores.set(r.uri, likes);
	}
	return reviews.sort((a, b) => scores.get(b.uri)! - scores.get(a.uri)!);
}
// Friends first is two disjoint keyset walks, not a local re-sort that
// would bury a friend's older review behind newer posts by strangers.
async function friendsFirst(
	db: D1Database,
	did: string,
	movieId: number,
	follows: string[],
	cursor?: string
) {
	const rest = 'rest:';
	const friends = cursor?.startsWith(rest)
		? { rows: [], cursor: null }
		: await selectMentions(db, did, { movieId, actors: follows, cursor }, 50);
	if (friends.cursor) return friends;
	if (friends.rows.length === 50) return { ...friends, cursor: rest };
	const others = await selectMentions(
		db,
		did,
		{
			movieId,
			exclude: follows,
			cursor: cursor?.startsWith(rest) ? cursor.slice(rest.length) : undefined
		},
		50 - friends.rows.length
	);
	return {
		rows: [...friends.rows, ...others.rows],
		cursor: others.cursor ? rest + others.cursor : null
	};
}
export async function feed(
	ctx: Context,
	query: { movieId?: number; actor?: string; sort: string; cursor?: string }
): Promise<SkyPage> {
	const { db, did, locals } = ctx;
	const { movieId, actor, sort, cursor } = query;
	if ((await ensureInit(db)).config.collections.mention?.repos?.[0] !== did)
		return { reviews: [], cursor: null, critics: false };
	const [list, follows] = await Promise.all([
		critics(locals),
		locals.did && locals.client && ['friends', 'following'].includes(sort)
			? getFollowedDids(locals.client, locals.did)
			: []
	]);
	const actors = actor
		? [actor]
		: sort === 'critics'
			? [...list]
			: sort === 'following'
				? follows
				: undefined;
	const empty = { reviews: [], cursor: null, critics: list.size > 0 };
	if (actors && !actors.length) return empty;
	const homePopular = !movieId && !actor && sort === 'popular';
	const ranked = homePopular ? await rankedMentions(db, did, cursor) : undefined;
	// Keep paging a cold-start Latest walk even if the cache warms between pages.
	if (homePopular && cursor?.startsWith('rank:') && !ranked) return empty;
	const page =
		ranked ??
		(movieId && sort === 'friends' && follows.length
			? await friendsFirst(db, did, movieId, follows, cursor)
			: await selectMentions(db, did, { movieId, actors, cursor }, movieId ? 50 : 20));
	if (!page.rows.length) return { ...empty, cursor: page.cursor };
	if (!(await grants(locals)).read) return { ...empty, permission: true };
	const rows = [...new Map(page.rows.map((r) => [r.subject.uri, r])).values()];
	const batches = await Promise.all(
		[rows.slice(0, 25), rows.slice(25)]
			.filter((b) => b.length)
			.map((b) =>
				read<{ posts: View[] }>(locals, 'app.bsky.feed.getPosts', {
					uris: b.map((r) => r.subject.uri)
				})
			)
	);
	const views = batches.flatMap((b) => b.posts);
	const hidden = await hiddenSubjects(db, views);
	const byUri = new Map(views.map((view) => [view.uri, view]));
	const scores: (number | undefined)[] = [];
	const reviews = rows.flatMap((row) => {
		const view = byUri.get(row.subject.uri);
		if (!view || !visible(view, hidden, row)) return [];
		scores.push(row.sentiment);
		return [card(view, row, list)];
	});
	if (!movieId) await fillMissingPosters(reviews.map((r) => r.media));
	return {
		reviews: movieId && sort === 'popular' ? popular(reviews, !locals.did) : reviews,
		cursor: page.cursor,
		critics: list.size > 0,
		sentiment: movieId ? estimate(scores) : undefined
	};
}
export async function conversation(
	ctx: Context,
	uri: string
): Promise<Conversation | 'permission' | null> {
	const { db, did, locals } = ctx;
	if ((await ensureInit(db)).config.collections.mention?.repos?.[0] !== did) return null;
	const [row] = (await selectMentions(db, did, { uri }, 1)).rows;
	if (!row) return null;
	const access = await grants(locals);
	if (!access.read) return 'permission';
	const [{ thread, threadgate }, list] = await Promise.all([
		read<{ thread: Thread; threadgate?: Threadgate }>(locals, 'app.bsky.feed.getPostThread', {
			uri,
			depth: 4,
			parentHeight: 0
		}),
		critics(locals)
	]);
	if (!thread.post) return null;
	const views: View[] = [];
	function gather(t: Thread) {
		if (!t.post || views.length >= 101) return;
		views.push(t.post);
		t.replies?.forEach(gather);
	}
	gather(thread);
	const hidden = await hiddenSubjects(db, views);
	for (const gate of [threadgate, thread.post.threadgate]) {
		for (const uri of gate?.record?.hiddenReplies ?? []) hidden.add(uri);
	}
	if (!visible(thread.post, hidden, row)) return null;
	function replies(t: Thread): PostData[] {
		return (t.replies ?? []).flatMap((r) =>
			r.post && views.includes(r.post) && visible(r.post, hidden)
				? [{ ...blueskyPostToPostData(r.post), cid: r.post.cid, replies: replies(r) }]
				: []
		);
	}
	const review = card(thread.post, row, list);
	review.post.replies = replies(thread);
	await fillMissingPosters([review.media]);
	return {
		review,
		cid: thread.post.cid,
		liked: !!thread.post.viewer?.like,
		replyDisabled: !!thread.post.viewer?.replyDisabled,
		canLike: access.like,
		canReply: access.reply
	};
}
