import {
	reviewFromRecord,
	type MediaSummary,
	type ReviewCardModel,
	type WatchActor
} from '@atmo-dev/kit/watch-data';
import type { Client } from '@atcute/client';
import type { Did } from '@atcute/lexicons';
import { contrail } from '$lib/contrail-client.server';
import { getCachedActorProfile } from '$lib/profiles.server';
import { getProfileStats, getProfileWatchlist, toMedia } from '$lib/profile.server';
import { getReviewAuthor, withViewerLikes } from '$lib/reviews.server';
import { fillMissingPosters } from '$lib/tmdb-posters.server';
import { getRequestEvent } from '$app/server';
import { d1FollowsStore, type FollowsStore, type StoredFollows } from '$lib/server/follows-store';
import { timed } from '$lib/server/timing';
import type { ReviewFeedPage } from '$lib/types';

/** Newest follows first; enough for anyone but very large accounts. */
export const MAX_FOLLOWS = 2_500;
const FOLLOW_PAGE_SIZE = 100;
/** How long a page waits for follows it has never read. */
const FOLLOWS_DEADLINE_MS = 5_000;
/** Refreshes run after the response, so they may take longer. */
const REFRESH_DEADLINE_MS = 15_000;
/** Older follows are still used, and read again after the response. */
export const FOLLOWS_FRESH_MS = 10 * 60 * 1000;
/** Up to 2,500 DIDs each: keep this isolate's share of memory small. */
const MAX_CACHED_VIEWERS = 100;
const ACTIVITY_LIMIT = 30;
const FRIEND_REVIEW_LIMIT = 3;
const WATCHLIST_LIMIT = 8;
const FOLLOW_COLLECTION = 'app.bsky.graph.follow';
const DID_PATTERN = /^did:[a-z]+:[a-zA-Z0-9._:%-]{1,2048}$/;

export type FriendActivity = {
	uri: string;
	author: WatchActor;
	media: MediaSummary;
	watchedAt: string;
	rating?: number;
	isRevisit: boolean;
	hasText: boolean;
	kind: FriendActivityKind;
};

export type FriendActivityKind = 'review' | 'watched' | 'liked' | 'watchlist';
const ACTIVITY_KINDS = new Set<string>(['review', 'watched', 'liked', 'watchlist']);

/** This isolate's copy of the stored follows. */
const followsCache = new Map<string, StoredFollows>();
/** Viewers whose follows this isolate is reading again. A flag, not a shared promise. */
const refreshing = new Set<string>();

/** Test hook. */
export function clearFollowsCache() {
	followsCache.clear();
	refreshing.clear();
}

function requestFollowsStore() {
	try {
		const db = getRequestEvent().platform?.env.DB;
		return db ? d1FollowsStore(db) : undefined;
	} catch {
		return undefined;
	}
}

/** Lets `work` finish after the response. */
function afterResponse(work: Promise<unknown>) {
	try {
		getRequestEvent().platform?.context?.waitUntil(work);
	} catch {
		// Outside a request it runs anyway.
	}
}

function isStale(follows: StoredFollows) {
	return Date.now() - follows.fetchedAt > FOLLOWS_FRESH_MS;
}

function remember(viewer: Did, follows: StoredFollows) {
	followsCache.delete(viewer);
	if (followsCache.size >= MAX_CACHED_VIEWERS) {
		followsCache.delete(followsCache.keys().next().value as string);
	}
	followsCache.set(viewer, follows);
}

/**
 * The DIDs the viewer follows, read from their own repository (newest first,
 * capped). Never in the shared cache. They are kept per viewer, in this
 * isolate's memory and in D1, so pages wait for the PDS only the first time:
 * follows older than ten minutes are still used, and read again after the
 * response.
 */
export async function getFollowedDids(
	client: Client,
	viewer: Did,
	{
		deadlineMs = FOLLOWS_DEADLINE_MS,
		store = requestFollowsStore()
	}: { deadlineMs?: number; store?: FollowsStore } = {}
): Promise<Did[]> {
	let known = followsCache.get(viewer);
	if (store && (!known || isStale(known))) {
		// Another isolate may have read them since.
		const stored = await store.read(viewer).catch((cause) => {
			console.error('Could not read stored follows', cause);
			return null;
		});
		if (stored && (!known || stored.fetchedAt > known.fetchedAt)) known = stored;
	}
	if (known) {
		remember(viewer, known);
		if (isStale(known)) refreshFollows(client, viewer, store, known);
		return known.dids;
	}
	const { follows, complete } = await timed('follows', () =>
		fetchFollowedDids(client, viewer, deadlineMs)
	);
	if (complete) {
		afterResponse(keepFollows(viewer, follows, store));
	} else {
		// Out of time: use the newest follows now, kept as already stale, and read
		// the whole list after the response.
		const partial = { ...follows, fetchedAt: 0 };
		afterResponse(keepFollows(viewer, partial, store));
		refreshFollows(client, viewer, store, partial);
	}
	return follows.dids;
}

/** Keeps follows in memory and in D1; settles once they are stored. */
async function keepFollows(viewer: Did, follows: StoredFollows, store: FollowsStore | undefined) {
	remember(viewer, follows);
	await store
		?.write(viewer, follows)
		.catch((cause) => console.error('Could not store follows', cause));
}

function refreshFollows(
	client: Client,
	viewer: Did,
	store: FollowsStore | undefined,
	previous: StoredFollows
) {
	if (refreshing.has(viewer)) return;
	refreshing.add(viewer);
	// One waitUntil covers the read and the write; the flag clears once stored.
	afterResponse(
		timed('follows refresh', () => fetchFollowedDids(client, viewer, REFRESH_DEADLINE_MS))
			.then(({ follows, complete }) => {
				// A slow PDS that gave only part of the list does not replace a whole one.
				if (complete || follows.dids.length >= previous.dids.length) {
					return keepFollows(viewer, follows, store);
				}
			})
			.catch((cause) => console.error('Could not refresh follows', cause))
			.finally(() => refreshing.delete(viewer))
	);
}

async function fetchFollowedDids(client: Client, viewer: Did, deadlineMs: number) {
	const dids = new Set<Did>();
	const deadline = AbortSignal.timeout(deadlineMs);
	let cursor: string | undefined;
	do {
		let response;
		try {
			response = await client.get('com.atproto.repo.listRecords', {
				params: { repo: viewer, collection: FOLLOW_COLLECTION, limit: FOLLOW_PAGE_SIZE, cursor },
				signal: deadline
			});
		} catch (cause) {
			// Out of time: the newest follows already read are enough.
			if (deadline.aborted && dids.size > 0) break;
			throw cause;
		}
		if (!response.ok) throw new Error(`Could not load follows (${response.status})`);
		for (const record of response.data.records) {
			const subject = (record.value as { subject?: unknown }).subject;
			if (typeof subject === 'string' && DID_PATTERN.test(subject) && subject !== viewer) {
				dids.add(subject as Did);
			}
		}
		cursor = response.data.cursor;
	} while (cursor && dids.size < MAX_FOLLOWS && !deadline.aborted);

	return {
		follows: { dids: [...dids].slice(0, MAX_FOLLOWS), fetchedAt: Date.now() },
		complete: !cursor || dids.size >= MAX_FOLLOWS
	};
}

export async function getFriendActivity(actors: Did[]): Promise<FriendActivity[]> {
	if (!actors.length) return [];
	const response = await contrail.get('watch.atmo.review.listActivity', {
		params: { actors, limit: ACTIVITY_LIMIT }
	});
	if (!response.ok) throw new Error(`Could not load friends' activity (${response.status})`);

	const activity = response.data.items.flatMap((item): FriendActivity[] => {
		const media = toMedia(item.did, item);
		if (!media || !ACTIVITY_KINDS.has(item.kind)) return [];
		return [
			{
				uri: item.uri,
				author: getReviewAuthor(item.did, response.data.profiles),
				media,
				watchedAt: item.watchedAt,
				...(item.rating ? { rating: item.rating } : {}),
				isRevisit: item.isRevisit,
				hasText: item.hasText,
				kind: item.kind as FriendActivityKind
			}
		];
	});
	await fillMissingPosters(activity.map((entry) => entry.media));
	return activity;
}

/**
 * One page of written reviews by the given people, newest first. `cursor` is
 * Contrail's keyset cursor; `null` when there is nothing after this page.
 */
export async function getFriendReviewsPage(
	actors: Did[],
	viewer: Did | null,
	{ limit, cursor }: { limit: number; cursor?: string }
): Promise<ReviewFeedPage> {
	if (!actors.length) return { reviews: [], cursor: null };
	const response = await contrail.get('watch.atmo.review.listWrittenByActors', {
		params: {
			actors,
			limit,
			order: 'desc',
			profiles: true,
			...(cursor ? { cursor } : {})
		}
	});
	if (!response.ok) throw new Error(`Could not load friends' reviews (${response.status})`);

	const profiles = response.data.profiles ?? [];
	const reviews = response.data.records.flatMap((record) => {
		const author = getReviewAuthor(record.did, profiles);
		const review = reviewFromRecord(record, author);
		if (!review?.text.trim()) return [];
		return [{ ...review, cid: record.cid, viewerLikeUri: null }];
	});
	const [withLikes] = await Promise.all([
		withViewerLikes(reviews, viewer),
		fillMissingPosters(reviews.map((review) => review.media))
	]);
	const next = response.data.cursor;
	return { reviews: withLikes, cursor: next && next !== cursor ? next : null };
}

/** The newest few for the home page, and whether there are more. */
export async function getFriendReviews(
	actors: Did[],
	viewer: Did
): Promise<{ reviews: ReviewCardModel[]; more: boolean }> {
	// One extra tells whether the friends' reviews page has more to show.
	const page = await getFriendReviewsPage(actors, viewer, { limit: FRIEND_REVIEW_LIMIT + 1 });
	// A cursor means a full page came back: more than the home page shows.
	return { reviews: page.reviews.slice(0, FRIEND_REVIEW_LIMIT), more: page.cursor !== null };
}

export const FRIEND_REVIEWS_PAGE_SIZE = 20;

export type FriendReviewsPage = ReviewFeedPage & {
	followsCount: number;
	/** The follows or reviews could not be read; do not claim there are none. */
	error: boolean;
};

/** The first page of `/friends/reviews`. Per viewer; never cached publicly. */
export async function loadFriendReviewsPage(
	viewer: Did,
	client: Client | null
): Promise<FriendReviewsPage> {
	const failed = { reviews: [], cursor: null, followsCount: 0, error: true };
	if (!client) return failed;
	try {
		const follows = await getFollowedDids(client, viewer);
		const page = await getFriendReviewsPage(follows, viewer, { limit: FRIEND_REVIEWS_PAGE_SIZE });
		return { ...page, followsCount: follows.length, error: false };
	} catch (cause) {
		console.error("Could not load friends' reviews", cause);
		return failed;
	}
}

/** A later page of `/friends/reviews`, for "More reviews". */
export async function loadMoreFriendReviews(viewer: Did, client: Client, cursor: string) {
	const follows = await getFollowedDids(client, viewer);
	return getFriendReviewsPage(follows, viewer, { limit: FRIEND_REVIEWS_PAGE_SIZE, cursor });
}

function logged<T>(label: string, fallback: T) {
	return (cause: unknown) => {
		console.error(`Could not load home ${label}`, cause);
		return fallback;
	};
}

export type FriendsHome = {
	activity: FriendActivity[];
	reviews: ReviewCardModel[];
	/** Friends wrote more reviews than `reviews` shows. */
	moreReviews: boolean;
	followsCount: number;
	/** The follows or friends' logs could not be read; do not claim nobody is here. */
	error: boolean;
};

/** What the people the viewer follows have logged and written. */
export async function loadFriends(
	viewer: Did,
	client: Client | null,
	mixed = false
): Promise<FriendsHome> {
	if (!client)
		return { activity: [], reviews: [], moreReviews: false, followsCount: 0, error: true };
	let error = false;
	const fail = <T>(label: string, fallback: T) => {
		const log = logged(label, fallback);
		return (cause: unknown) => {
			error = true;
			return log(cause);
		};
	};
	const follows = await getFollowedDids(client, viewer).catch(fail('follows', [] as Did[]));
	const [activity, reviews] = await Promise.all([
		getFriendActivity(follows).catch(fail('activity', [] as FriendActivity[])),
		(mixed
			? getFriendReviewsPage(follows, viewer, { limit: FRIEND_REVIEWS_PAGE_SIZE }).then((page) => ({
					reviews: page.reviews,
					more: !!page.cursor
				}))
			: getFriendReviews(follows, viewer)
		).catch(fail('reviews', { reviews: [] as ReviewCardModel[], more: false }))
	]);
	return {
		activity,
		reviews: reviews.reviews,
		moreReviews: reviews.more,
		followsCount: follows.length,
		error
	};
}

/**
 * The viewer's own part of the signed-in home page. Never cached publicly.
 * Friends load separately (`loadFriends`) and stream in, since reading a large
 * follow list can take a few seconds.
 */
export async function loadViewerHome(viewer: Did, fresh = false, locals?: App.Locals) {
	const [watchlist, stats, profile] = await Promise.all([
		getProfileWatchlist(viewer, 1, WATCHLIST_LIMIT)
			.then((page) => page.items)
			.catch(logged('watchlist', [] as MediaSummary[])),
		getProfileStats(viewer).catch(logged('stats', null)),
		getCachedActorProfile(viewer, fresh, locals).catch(logged('profile', null))
	]);

	return {
		name: profile?.displayName?.trim() || profile?.handle || null,
		watchlist,
		hasLogged: stats ? stats.watched > 0 : true
	};
}
