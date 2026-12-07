import type { Client } from '@atcute/client';
import type { Did } from '@atcute/lexicons';
import { contrail } from '$lib/contrail-client.server';
import { getActorProfile } from '$lib/profiles.server';
import { getProfileStats, getProfileWatchlist, toMedia } from '$lib/profile.server';
import { getReviewAuthor, toReview } from '$lib/reviews.server';
import type { ActorSummary, MediaSummary, ReviewCardModel } from '$lib/types';

/** Newest follows first; enough for anyone but very large accounts. */
export const MAX_FOLLOWS = 2_500;
const FOLLOW_PAGE_SIZE = 100;
const FOLLOWS_DEADLINE_MS = 5_000;
/** Follows change rarely; this per-viewer cache lives only in this isolate's memory. */
const FOLLOWS_TTL_MS = 10 * 60 * 1000;
const MAX_CACHED_VIEWERS = 500;
const ACTIVITY_LIMIT = 12;
const FRIEND_REVIEW_LIMIT = 3;
const WATCHLIST_LIMIT = 8;
const FOLLOW_COLLECTION = 'app.bsky.graph.follow';
const DID_PATTERN = /^did:[a-z]+:[a-zA-Z0-9._:%-]{1,2048}$/;

export type FriendActivity = {
	uri: string;
	author: ActorSummary;
	media: MediaSummary;
	watchedAt: string;
	rating?: number;
	isRevisit: boolean;
	hasText: boolean;
	kind: FriendActivityKind;
};

export type FriendActivityKind = 'review' | 'watched' | 'liked' | 'watchlist';
const ACTIVITY_KINDS = new Set<string>(['review', 'watched', 'liked', 'watchlist']);

const followsCache = new Map<string, { expiresAt: number; dids: Did[] }>();

/** Test hook. */
export function clearFollowsCache() {
	followsCache.clear();
}

/**
 * The DIDs the viewer follows, read from their own repository (newest first,
 * capped). Cached briefly per viewer in memory, never in the shared cache.
 */
export async function getFollowedDids(
	client: Client,
	viewer: Did,
	deadlineMs = FOLLOWS_DEADLINE_MS
): Promise<Did[]> {
	const cached = followsCache.get(viewer);
	if (cached && cached.expiresAt > Date.now()) return cached.dids;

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

	const result = [...dids].slice(0, MAX_FOLLOWS);
	if (followsCache.size >= MAX_CACHED_VIEWERS) {
		followsCache.delete(followsCache.keys().next().value as string);
	}
	followsCache.set(viewer, { expiresAt: Date.now() + FOLLOWS_TTL_MS, dids: result });
	return result;
}

export async function getFriendActivity(actors: Did[]): Promise<FriendActivity[]> {
	if (!actors.length) return [];
	const response = await contrail.get('watch.atmo.review.listActivity', {
		params: { actors, limit: ACTIVITY_LIMIT }
	});
	if (!response.ok) throw new Error(`Could not load friends' activity (${response.status})`);

	return response.data.items.flatMap((item): FriendActivity[] => {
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
}

export async function getFriendReviews(actors: Did[], viewer: Did): Promise<ReviewCardModel[]> {
	if (!actors.length) return [];
	const response = await contrail.get('watch.atmo.review.listWrittenByActors', {
		params: {
			actors,
			limit: FRIEND_REVIEW_LIMIT,
			order: 'desc',
			profiles: true,
			hydrateLikes: 50
		}
	});
	if (!response.ok) throw new Error(`Could not load friends' reviews (${response.status})`);

	const profiles = response.data.profiles ?? [];
	return response.data.records.flatMap((record) => {
		const author = getReviewAuthor(record.did, profiles);
		const review = toReview(record, author.handle);
		if (!review?.text.trim()) return [];
		return [
			{
				...review,
				author,
				viewerLikeUri: record.likes?.find((like) => like.did === viewer)?.uri ?? null
			}
		];
	});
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
	followsCount: number;
	/** The follows or friends' logs could not be read; do not claim nobody is here. */
	error: boolean;
};

/** What the people the viewer follows have logged and written. */
export async function loadFriends(viewer: Did, client: Client | null): Promise<FriendsHome> {
	if (!client) return { activity: [], reviews: [], followsCount: 0, error: true };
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
		getFriendReviews(follows, viewer).catch(fail('reviews', [] as ReviewCardModel[]))
	]);
	return { activity, reviews, followsCount: follows.length, error };
}

/**
 * The viewer's own part of the signed-in home page. Never cached publicly.
 * Friends load separately (`loadFriends`) and stream in, since reading a large
 * follow list can take a few seconds.
 */
export async function loadViewerHome(viewer: Did) {
	const [watchlist, stats, profile] = await Promise.all([
		getProfileWatchlist(viewer, 1, WATCHLIST_LIMIT)
			.then((page) => page.items)
			.catch(logged('watchlist', [] as MediaSummary[])),
		getProfileStats(viewer).catch(logged('stats', null)),
		getActorProfile(viewer).catch(logged('profile', null))
	]);

	return {
		name: profile?.displayName?.trim() || profile?.handle || null,
		watchlist,
		hasLogged: stats ? stats.watched > 0 : true
	};
}
