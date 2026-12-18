import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { createSqliteDatabase } from '@atmo-dev/contrail/sqlite';
import { recordsTableName } from '@atmo-dev/contrail';
import {
	collection,
	mentionQuery,
	moviePresenceSql,
	recentMentionsSql,
	rankedMentions,
	publisher,
	selectMentions,
	validMention,
	withMentions
} from './mentions';
import { config } from '$lib/contrail.config';
import { hasMovieMentions } from './movie-mentions';
import { ensureInit, handleContrailRequest } from './contrail/runtime';
import { diversify, refreshPopular } from './sky-ranking';
import { conversation, estimate, feed, visible } from './bluesky';
import { readScopes, likeScope, replyScope, popularAmongFriends, mix } from '$lib/bluesky';
import { interact } from '$lib/bluesky.remote';
const mocks = vi.hoisted(() => ({
	permissions: vi.fn(),
	event: vi.fn(),
	env: {
		BLUESKY_REVIEWS: 'true',
		BLUESKY_REVIEW_PUBLISHER: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa',
		BLUESKY_CRITIC_LIST: ''
	}
}));
vi.mock('$env/dynamic/private', () => ({ env: mocks.env }));
vi.mock('$lib/atproto', () => ({ atproto: { api: { getPermissions: mocks.permissions } } }));
vi.mock('$app/server', () => ({
	getRequestEvent: mocks.event,
	command: (_schema: unknown, run: object) => Object.assign(run, { __: { type: 'command' } })
}));
vi.mock('$lib/home-signed-in.server', () => ({ getFollowedDids: async () => ['did:plc:friend'] }));
vi.mock('$lib/tmdb-posters.server', () => ({ fillMissingPosters: vi.fn() }));
const did = mocks.env.BLUESKY_REVIEW_PUBLISHER;
const cid = 'bafyreib' + 'a'.repeat(51);
const viewer = 'did:plc:viewer';
const get = vi.fn(),
	post = vi.fn();
const locals = { client: { get, post }, session: null, did: viewer } as unknown as App.Locals;
const anonymous = { client: null, session: null, did: null };
function association(i: number) {
	const author = i === 1 ? 'did:plc:friend' : `did:plc:user${i}`;
	return {
		$type: collection,
		subject: { uri: `at://${author}/app.bsky.feed.post/key${i}`, cid },
		author,
		tmdbId: 603,
		subjectCreatedAt: new Date(Date.UTC(2026, 1, 1, 0, i)).toISOString(),
		createdAt: '2026-03-01T00:00:00Z',
		sentiment: i % 2 ? 70 : -50
	};
}
function view(i: number) {
	const row = association(i);
	return {
		...row.subject,
		author: { did: row.author, handle: `critic${i}.example` },
		record: { text: 'A remarkable film.', createdAt: row.subjectCreatedAt },
		likeCount: 100 - i
	};
}
let db: D1Database;
async function seed(n: number, owner = did) {
	for (let i = 1; i <= n; i++)
		await db
			.prepare(
				`INSERT INTO ${recordsTableName('mention')} (uri,did,rkey,cid,record,time_us,indexed_at) VALUES (?,?,?,?,?,?,0)`
			)
			.bind(
				`at://${owner}/${collection}/${i}`,
				owner,
				String(i),
				cid,
				JSON.stringify(association(i)),
				i
			)
			.run();
}
beforeEach(async () => {
	vi.resetAllMocks();
	vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
	db = createSqliteDatabase(':memory:') as unknown as D1Database;
	mocks.event.mockReturnValue({ locals, platform: { env: { DB: db } } });
	mocks.permissions.mockResolvedValue({
		did: viewer,
		grantedScope: [readScopes, likeScope, replyScope].join(' ')
	});
	await ensureInit(db);
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	mocks.env.BLUESKY_REVIEW_PUBLISHER = did;
	mocks.env.BLUESKY_CRITIC_LIST = '';
});
it('keeps the original config unless both settings are present; admits only the publisher', async () => {
	expect(publisher({})).toBeNull();
	expect(publisher({ BLUESKY_REVIEWS: 'true' })).toBeNull();
	expect(publisher({ BLUESKY_REVIEWS: 'true', BLUESKY_REVIEW_PUBLISHER: 'invalid' })).toBeNull();
	expect(withMentions(config, null)).toBe(config);
	const live = withMentions(config, did);
	expect(live.collections.mention.repos).toEqual([did]);
	expect(live.orderedSource).toBe(config.orderedSource);
	expect(live.collections.mention.methods).toEqual([]);
	await seed(1, 'did:plc:fake');
	expect((await selectMentions(db, did, { movieId: 603 }, 1)).rows).toHaveLength(0);
	const row = association(1);
	expect(validMention(row)).toBe(true);
	expect(validMention({ ...row, sentiment: undefined })).toBe(true);
	expect(validMention({ ...row, tmdbId: undefined, movie: { tmdbId: 603 } })).toBe(false);
	expect(
		live.collections.mention.recordFilter?.({
			...row,
			author: did,
			subject: { ...row.subject, uri: `at://${did}/app.bsky.feed.post/self` }
		})
	).toBe(false);
	const response = await handleContrailRequest(
		new Request('https://watch.test/xrpc/watch.atmo.mention.listRecords'),
		db
	);
	expect(response.ok).toBe(false);
	for (const field of [
		{ author: did },
		{ subject: { uri: row.subject.uri, cid: 'bad' } },
		{ tmdbId: 0 },
		{ sentiment: 101 },
		{ sentiment: 2.5 },
		{ subjectCreatedAt: 'yesterday' }
	])
		expect(validMention({ ...row, ...field })).toBe(false);
});
it('accepts absent or boolean spoiler flags and hydrates the same value in feeds and threads', async () => {
	const row = association(1);
	expect(validMention(row)).toBe(true);
	for (const value of [null, 1, 0, 'true', 'false', {}])
		expect(validMention({ ...row, containsSpoilers: value })).toBe(false);
	await seed(1);
	const ctx = { db, did, locals };
	get.mockImplementation((method) => ({
		ok: true,
		data: method === 'app.bsky.feed.getPosts' ? { posts: [view(1)] } : { thread: { post: view(1) } }
	}));
	for (const containsSpoilers of [undefined, true, false]) {
		const value = { ...row, containsSpoilers };
		expect(validMention(value)).toBe(true);
		await db
			.prepare(`UPDATE ${recordsTableName('mention')} SET record=?`)
			.bind(JSON.stringify(value))
			.run();
		for (const query of [
			{ sort: 'newest', actor: row.author },
			{ sort: 'popular', movieId: 603 },
			{ sort: 'following' }
		]) {
			const result = await feed(ctx, query);
			expect(result.reviews[0].containsSpoilers).toBe(containsSpoilers);
		}
		const thread = await conversation(ctx, row.subject.uri);
		expect(thread && thread !== 'permission' && thread.review.containsSpoilers).toBe(
			containsSpoilers
		);
	}
});
it('keeps native reads available and disables mentions on a publisher scope mismatch', async () => {
	const wrong = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb';
	const pending = () =>
		db.prepare('SELECT did, completed FROM backfills WHERE collection=?').bind(collection).all();
	expect((await pending()).results).toEqual([{ did, completed: 0 }]);
	await db.prepare('UPDATE backfills SET completed=1 WHERE collection=?').bind(collection).run();
	await seed(1, wrong);
	const warning = vi.spyOn(console, 'error').mockImplementation(() => {});
	mocks.env.BLUESKY_REVIEW_PUBLISHER = wrong;
	// A new binding to the same projection simulates a cold isolate after a config change.
	const cold = Object.create(db) as D1Database;
	expect((await ensureInit(cold)).config.collections.mention).toBeUndefined();
	expect(warning).toHaveBeenCalledWith(expect.stringContaining('publisher differs'));
	const response = await handleContrailRequest(
		new Request('https://watch.test/xrpc/watch.atmo.video.listRecords'),
		cold
	);
	expect(response.status).toBe(200);
	const ctx = { db: cold, did: wrong, locals };
	expect((await feed(ctx, { sort: 'popular', movieId: 603 })).reviews).toEqual([]);
	expect(await conversation(ctx, view(1).uri)).toBeNull();
	expect(get).not.toHaveBeenCalled();
	mocks.env.BLUESKY_REVIEW_PUBLISHER = did;
	expect((await ensureInit(Object.create(db))).config.collections.mention.repos).toEqual([did]);
	expect((await pending()).results).toEqual([{ did, completed: 1 }]);
});
it('advances across an invalid last row and a completely filtered page', async () => {
	await seed(5);
	await db
		.prepare(
			`UPDATE ${recordsTableName('mention')} SET record=json_set(record,'$.sentiment',101) WHERE rkey IN ('4','3','2')`
		)
		.run();
	const first = await selectMentions(db, did, { movieId: 603 }, 2);
	expect(first.rows).toEqual([association(5)]);
	expect(JSON.parse(first.cursor!)).toEqual([
		association(4).subjectCreatedAt,
		`at://${did}/${collection}/4`
	]);
	const second = await selectMentions(db, did, { movieId: 603, cursor: first.cursor! }, 2);
	expect(second.rows).toHaveLength(0);
	expect(JSON.parse(second.cursor!)).toEqual([
		association(2).subjectCreatedAt,
		`at://${did}/${collection}/2`
	]);
	expect((await selectMentions(db, did, { movieId: 603, cursor: second.cursor! }, 2)).rows).toEqual(
		[association(1)]
	);
});
it('uses an indexed, trusted visibility hint without hydration and isolates database failures', async () => {
	await seed(1, 'did:plc:fake');
	expect(await hasMovieMentions(db, 603)).toBe(false);
	await seed(1);
	expect(await hasMovieMentions(db, 603)).toBe(true);
	expect(await hasMovieMentions(db, 604)).toBe(false);
	const plan = await db.prepare(`EXPLAIN QUERY PLAN ${moviePresenceSql}`).bind(did, 603).all();
	expect(JSON.stringify(plan.results)).toContain('idx_sky_0');
	await db.prepare(`UPDATE ${recordsTableName('mention')} SET cid=NULL`).run();
	expect(await hasMovieMentions(db, 603)).toBe(false);
	await db.prepare(`DROP TABLE ${recordsTableName('mention')}`).run();
	expect(await hasMovieMentions(db, 603)).toBe(false);
	expect(fetch).not.toHaveBeenCalled();
});
it('bounds public ranking work, preserves the last good references and hydrates only the viewer page', async () => {
	const now = Date.UTC(2026, 1, 1, 6);
	const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
	await seed(305);
	await seed(1, 'did:plc:other');
	const plan = await db
		.prepare(`EXPLAIN QUERY PLAN ${recentMentionsSql}`)
		.bind(did, new Date(now).toISOString())
		.all();
	expect(JSON.stringify(plan.results)).toContain('idx_sky_4');
	const fromUri = (uri: string) => Number(uri.split('/key')[1]);
	vi.mocked(fetch).mockImplementation(async (input) => {
		const url = new URL(String(input));
		expect(url.origin).toBe('https://public.api.bsky.app');
		const uris = url.searchParams.getAll('uris');
		expect(uris).toHaveLength(25);
		return Response.json({
			posts: uris.map((uri) => {
				const i = fromUri(uri);
				return {
					...view(i),
					likeCount: 1,
					replyCount: i === 8 ? 200 : 0,
					repostCount: i === 7 ? 1000 : 0,
					labels: i === 7 ? [{ val: 'porn' }] : []
				};
			})
		});
	});
	await refreshPopular(db);
	await refreshPopular(db);
	expect(fetch).toHaveBeenCalledTimes(12);
	expect(get).not.toHaveBeenCalled();
	const snapshot = async () =>
		(await db.prepare('SELECT refs FROM watch_sky_popular').first<{ refs: string }>())?.refs;
	const stored = await snapshot();
	expect(JSON.parse(stored!)).toHaveLength(100);
	expect(JSON.parse(stored!)[0]).toEqual({ uri: `at://${did}/${collection}/8`, cid });
	const page = await rankedMentions(db, did);
	expect(page?.cursor).toBe('rank:20');
	expect(page?.rows).toHaveLength(20);
	expect((await rankedMentions(db, did, 'rank:80'))?.cursor).toBeNull();
	expect(await rankedMentions(db, 'did:plc:other')).toBeUndefined();
	await db.prepare(`UPDATE ${recordsTableName('mention')} SET cid=NULL WHERE rkey='8'`).run();
	get.mockImplementation(async (_method, { params }: { params: { uris: string[] } }) => ({
		ok: true,
		data: {
			posts: params.uris.map((uri, i) => ({ ...view(fromUri(uri)), viewer: { muted: i === 0 } }))
		}
	}));
	const result = await feed({ db, did, locals }, { sort: 'popular' });
	expect(get).toHaveBeenCalledOnce();
	expect(get.mock.calls[0][1].params.uris).toHaveLength(19);
	expect(result.reviews).toHaveLength(18);
	expect(result.reviews[0].uri).toBe(page?.rows[2].subject.uri);
	mocks.permissions.mockResolvedValue(null);
	expect((await feed({ db, did, locals }, { sort: 'popular' })).permission).toBe(true);
	expect(get).toHaveBeenCalledOnce();
	expect(fetch).toHaveBeenCalledTimes(12);
	clock.mockReturnValue(now + 31 * 60000);
	vi.mocked(fetch).mockRejectedValue(new Error('offline'));
	await expect(refreshPopular(db)).rejects.toThrow('offline');
	expect(await snapshot()).toBe(stored);
	const attempts = vi.mocked(fetch).mock.calls.length;
	await refreshPopular(db);
	expect(fetch).toHaveBeenCalledTimes(attempts);
});
it('uses source dates, not association dates, and falls back to Latest before the first ranking', async () => {
	vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 2, 1));
	await seed(2);
	get.mockResolvedValue({ ok: true, data: { posts: [view(1), view(2)] } });
	expect((await feed({ db, did, locals }, { sort: 'popular' })).reviews.map((r) => r.uri)).toEqual([
		view(2).uri,
		view(1).uri
	]);
	await refreshPopular(db);
	expect(fetch).not.toHaveBeenCalled();
	expect(await rankedMentions(db, did)).toBeUndefined();
});
it('balances repeated films and authors without discarding the remaining results', () => {
	const candidates = [1, 2, 3, 4].map((i) => ({
		ref: { uri: String(i), cid },
		row: {
			...association(i),
			tmdbId: i < 3 ? 1 : i,
			author: i === 3 ? association(1).author : association(i).author
		},
		score: 10 - i
	}));
	expect(diversify(candidates).map((ref) => ref.uri)).toEqual(['1', '4', '2', '3']);
});
it('seeks movie, actor and direct ranges and pages by original post date', async () => {
	await seed(4);
	const first = await selectMentions(db, did, { movieId: 603 }, 2);
	expect(first.rows.map((r) => r.author)).toEqual(['did:plc:user4', 'did:plc:user3']);
	const second = await selectMentions(db, did, { movieId: 603, cursor: first.cursor! }, 2);
	expect(second.rows.map((r) => r.author)).toEqual(['did:plc:user2', 'did:plc:friend']);
	expect(second.cursor).toBeNull();
	for (const selection of [
		{ actors: [association(1).author] },
		{ movieId: 603, actors: [association(1).author] },
		{ uri: association(1).subject.uri }
	]) {
		expect((await selectMentions(db, did, selection, 5)).rows).toEqual([association(1)]);
		const { sql, args } = mentionQuery(did, selection, 5);
		const plan = await db
			.prepare(`EXPLAIN QUERY PLAN ${sql}`)
			.bind(...args)
			.all();
		expect(JSON.stringify(plan.results)).toContain('idx_sky_');
	}
});
it('excludes mismatched revisions, labels, muted or blocked authors and quoted accounts', () => {
	const v = view(1);
	expect(visible(v, new Set(), association(1))).toBe(true);
	for (const extra of [
		{ cid: 'old' },
		{ labels: [{ val: 'porn' }] },
		{ author: { ...v.author, viewer: { muted: true } } },
		{ embed: { record: { author: { viewer: { blockedBy: true } } } } }
	])
		expect(visible({ ...v, ...extra } as typeof v, new Set(), association(1))).toBe(false);
	expect(visible(v, new Set([v.author.did]))).toBe(false);
	expect(estimate([0, 2, 3])).toBeUndefined();
	expect(estimate([-21, -20, 20, 21, 0, 0, 0, 0, 0, 0, undefined])).toEqual({
		positive: 1,
		mixed: 8,
		negative: 1
	});
});
it('batches personalized requests, ranks friends first, and never falls back to public reads', async () => {
	await seed(53);
	get.mockImplementation((_name, { params }) => ({
		ok: true,
		data: { posts: params.uris.map((uri: string) => view(Number(uri.split('key')[1]))) }
	}));
	const ctx = { db, did, locals };
	const page = await feed(ctx, { sort: 'friends', movieId: 603 });
	expect(page.reviews[0].uri).toBe(view(1).uri);
	expect(get.mock.calls.map((c) => c[1].params.uris.length)).toEqual([25, 25]);
	expect(page.reviews[0]).not.toHaveProperty('sentiment');
	expect(mix([], page.reviews)[0].uri).toBe(view(53).uri);
	expect(popularAmongFriends([...page.reviews, page.reviews[0]])[0].people.size).toBe(50);
	const second = await feed(ctx, { sort: 'friends', movieId: 603, cursor: page.cursor! });
	expect(second.reviews.map((r) => r.uri)).toEqual([view(4).uri, view(3).uri, view(2).uri]);
	expect(second.cursor).toBeNull();
	get.mockRejectedValueOnce(new Error('offline'));
	await expect(feed(ctx, { sort: 'following' })).rejects.toThrow('offline');
	mocks.permissions.mockResolvedValue({ did: viewer, grantedScope: 'atproto' });
	expect((await feed(ctx, { sort: 'following' })).permission).toBe(true);
	expect(fetch).not.toHaveBeenCalled();
});
it('uses only configured public curation list membership, cached by list URI', async () => {
	await seed(2);
	const list = 'at://did:plc:owner/app.bsky.graph.list/film';
	mocks.env.BLUESKY_CRITIC_LIST = list;
	vi.mocked(fetch).mockResolvedValueOnce(
		Response.json({
			list: { uri: list, purpose: 'app.bsky.graph.defs#curatelist' },
			items: [{ subject: { did: view(2).author.did } }]
		})
	);
	get.mockResolvedValue({ ok: true, data: { posts: [view(1), view(2)] } });
	const ctx = { db, did, locals };
	expect((await feed(ctx, { sort: 'critics', movieId: 603 })).reviews.map((r) => r.uri)).toEqual([
		view(2).uri
	]);
	expect((await feed(ctx, { sort: 'newest', movieId: 603 })).reviews.map((r) => r.critic)).toEqual([
		true,
		false
	]);
	expect(fetch).toHaveBeenCalledOnce();
});
it('coalesces list reads and caches failures briefly without awaiting another request', async () => {
	const list = 'at://did:plc:owner/app.bsky.graph.list/offline';
	mocks.env.BLUESKY_CRITIC_LIST = list;
	const deferred = Promise.withResolvers<Response>();
	vi.mocked(fetch).mockReturnValueOnce(deferred.promise);
	const load = (request = locals) =>
		feed({ db, did, locals: request }, { sort: 'critics', movieId: 603 });
	const first = load(),
		second = load();
	await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
	expect((await load({ ...locals })).critics).toBe(false);
	deferred.reject(new Error('offline'));
	expect((await Promise.all([first, second])).map((x) => x.critics)).toEqual([false, false]);
	expect((await load()).critics).toBe(false);
	expect(fetch).toHaveBeenCalledOnce();
	vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61000);
	await load();
	expect(fetch).toHaveBeenCalledTimes(2);
});
it('omits threadgate-hidden replies and descendants from both gate locations', async () => {
	await seed(1);
	get.mockResolvedValue({
		ok: true,
		data: {
			threadgate: { record: { hiddenReplies: [view(2).uri] } },
			thread: {
				post: { ...view(1), threadgate: { record: { hiddenReplies: [view(4).uri] } } },
				replies: [
					{ post: view(2), replies: [{ post: view(3) }] },
					{ post: view(4), replies: [{ post: view(5) }] },
					{ post: view(6) }
				]
			}
		}
	});
	const result = await conversation({ db, locals, did }, view(1).uri);
	expect(result && result !== 'permission' && result.review.post.replies).toEqual([
		expect.objectContaining({ uri: view(6).uri, cid: view(6).cid })
	]);
});
it('ranks anonymous likes on demand and drops missing posts', async () => {
	await seed(3);
	vi.mocked(fetch).mockResolvedValue(Response.json({ posts: [view(1), view(3)] }));
	const page = await feed({ db, did, locals: anonymous }, { sort: 'popular', movieId: 603 });
	expect(page.reviews.map((r) => r.uri)).toEqual([view(1).uri, view(3).uri]);
	expect(get).not.toHaveBeenCalled();
});
it('rechecks thread, grants, viewer and CID before mocked public replies or likes', async () => {
	await seed(1);
	const uri = view(1).uri;
	const thread = {
		post: view(1),
		replies: [{ post: view(2) }, { post: { ...view(3), viewer: { hidden: true } } }]
	};
	get.mockResolvedValue({ ok: true, data: { thread } });
	post.mockResolvedValue({ ok: true, data: { uri: 'mock' } });
	const result = await conversation({ db, locals, did }, uri);
	expect(result && result !== 'permission' && result.review.post.replies).toHaveLength(1);
	const action = { viewer, uri, cid, action: 'reply' as const, text: 'Good point.' };
	await expect(interact({ ...action, viewer: did })).rejects.toMatchObject({ status: 401 });
	await expect(interact({ ...action, cid: 'old' })).rejects.toMatchObject({ status: 409 });
	expect(post).not.toHaveBeenCalled();
	await interact(action);
	expect(post.mock.calls[0][1].input.record.reply).toEqual({
		parent: { uri, cid },
		root: { uri, cid }
	});
	await interact({ ...action, action: 'like' });
	expect(post.mock.calls[1][1].input.record.subject).toEqual({ uri, cid });
});
