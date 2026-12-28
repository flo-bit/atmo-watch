import type { ActorIdentifier, Did, ResourceUri } from '@atcute/lexicons';
import {
	accountHandle,
	reviewFromRecord,
	supportedCreativeWorkType,
	type ReviewCardModel,
	type SupportedCreativeWorkType,
	type WatchActor
} from '@atmo-dev/kit/watch-data';
import { getAtprotoCdnImageUrl } from '$lib/atproto/images';
import { cachePublicData, getPublicDataCache } from '$lib/cache.server';
import { resolveProfiles } from '@atmo-dev/contrail';
import { contrail, getProjection } from '$lib/contrail-client.server';
import { commentTotal, directComments, threadReplies } from '$lib/server/contrail/review-threads';
import { timed } from '$lib/server/timing';
import { fillMissingPosters } from '$lib/tmdb-posters.server';
import type * as CommentListRecords from '$lib/contrail/types/types/watch/atmo/comment/listRecords';
import type * as ReviewListRecords from '$lib/contrail/types/types/watch/atmo/review/listRecords';
import type { ReviewFeedPage, ReviewCommentModel, TopRatedMedia } from '$lib/types';

const REVIEW_LIST_METHOD = 'watch.atmo.review.listRecords' as const;
const WRITTEN_REVIEW_LIST_METHOD = 'watch.atmo.review.listWrittenRecords' as const;
const RATING_SUMMARY_METHOD = 'watch.atmo.review.getRatingSummary' as const;
const TOP_RATED_METHOD = 'watch.atmo.review.getTopRated' as const;
const VIEWER_LIKES_METHOD = 'watch.atmo.like.getViewerLikes' as const;
/** The most subjects `getViewerLikes` takes at once. */
const VIEWER_LIKES_BATCH = 100;
const PUBLIC_REVIEW_TTL = 60;

export function getReviewAuthor(
	did: string,
	profiles: ReviewListRecords.ProfileEntry[]
): WatchActor {
	const bskyProfile = profiles.find(
		(profile) => profile.did === did && profile.collection === 'app.bsky.actor.profile'
	);
	const popfeedProfile = profiles.find(
		(profile) => profile.did === did && profile.collection === 'social.popfeed.actor.profile'
	);
	const profile = bskyProfile ?? popfeedProfile;
	const avatar =
		bskyProfile?.value && 'avatar' in bskyProfile.value ? bskyProfile.value.avatar : undefined;

	return {
		did,
		handle: accountHandle(profile?.handle, did),
		displayName: popfeedProfile?.value?.displayName ?? bskyProfile?.value?.displayName,
		avatarUrl: avatar ? getAtprotoCdnImageUrl({ did, blob: avatar, preset: 'avatar' }) : undefined
	};
}

function getCommentAuthor(
	did: string,
	profiles: Map<string, CommentListRecords.ProfileEntry>
): WatchActor {
	const profile = profiles.get(did);
	const avatar = profile?.value && 'avatar' in profile.value ? profile.value.avatar : undefined;
	return {
		did,
		handle: accountHandle(profile?.handle, did),
		displayName: profile?.value?.displayName,
		avatarUrl: avatar ? getAtprotoCdnImageUrl({ did, blob: avatar, preset: 'avatar' }) : undefined
	};
}

function unavailable(part: string) {
	return (cause: unknown) => {
		console.error(`Could not load review ${part}`, cause);
		return null;
	};
}

async function getCommentPage(review: string, page: number, replyPage: number) {
	const { db, config } = await getProjection();
	const direct = await directComments(db, review, page);
	if (direct.page !== page) replyPage = 1;
	const [replies, total] = await Promise.all([
		threadReplies(
			db,
			review,
			direct.results.map((row) => row.uri),
			direct.page === 1,
			replyPage
		).catch(unavailable('replies')),
		direct.pages > 1 ? commentTotal(db, review).catch(unavailable('comment count')) : null
	]);
	const rows = [...direct.results, ...(replies?.rows ?? [])];
	let commentCount = total;
	if (direct.pages === 1 && replies) {
		commentCount =
			replies.more || replies.page > 1
				? await commentTotal(db, review).catch(unavailable('comment count'))
				: rows.length;
	}
	const dids = [...new Set(rows.map((row) => row.did))];
	const profiles = await resolveProfiles(db, config, dids).catch(unavailable('comment authors'));
	const authors = new Map<string, CommentListRecords.ProfileEntry>();
	for (const entries of Object.values(profiles ?? {})) {
		const profile =
			entries.find((entry) => entry.collection === 'app.bsky.actor.profile') ?? entries[0];
		if (profile) authors.set(profile.did, profile as CommentListRecords.ProfileEntry);
	}

	const comments: ReviewCommentModel[] = rows.map((row) => {
		const value: CommentListRecords.Record['value'] = JSON.parse(row.record);
		return {
			uri: row.uri,
			cid: row.cid,
			author: getCommentAuthor(row.did, authors),
			text: value.text,
			createdAt: value.createdAt,
			parentUri: value.subjectUri,
			rootUri: value.rootUri ?? null
		};
	});
	comments.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
	return {
		comments,
		commentPage: direct.page,
		commentPages: direct.pages,
		replyPage: replies?.page ?? replyPage,
		moreReplies: replies?.more ?? false,
		commentsIncomplete: replies === null,
		commentCount
	};
}

async function getViewerLikeUri(reviewUri: string, viewerDid: Did | null) {
	if (!viewerDid) return null;

	const response = await contrail.get(VIEWER_LIKES_METHOD, {
		params: { actor: viewerDid, subjectUris: [reviewUri as ResourceUri] }
	});
	if (!response.ok) {
		throw new Error(`Could not load viewer review like from Contrail (${response.status})`);
	}
	return response.data.likes[0]?.uri ?? null;
}

export async function getReviewInteractions(
	reviewUri: string,
	viewerDid: Did | null,
	likeCount: number,
	page = 1,
	replyPage = 1
) {
	const [thread, viewerLikeUri] = await Promise.all([
		timed('db.reviewComments', () => getCommentPage(reviewUri, page, replyPage)).catch(
			unavailable('comments')
		),
		getViewerLikeUri(reviewUri, viewerDid).catch(unavailable('viewer like'))
	]);
	return {
		likeCount,
		viewerLikeUri,
		...(thread ?? {
			comments: [],
			commentPage: page,
			commentPages: 1,
			replyPage,
			moreReplies: false,
			commentsIncomplete: true,
			commentCount: null
		})
	};
}

export async function getRecentReviewsPage({
	cursor,
	limit,
	viewerDid,
	fresh = false
}: {
	cursor?: string;
	limit: number;
	viewerDid?: Did | null;
	/** Skip the shared cache (the viewer just wrote something). */
	fresh?: boolean;
}): Promise<ReviewFeedPage> {
	const load = () => loadRecentReviewsPage(cursor, limit);
	const page = fresh
		? await load()
		: await cachePublicData(
				getPublicDataCache(PUBLIC_REVIEW_TTL),
				`contrail:recent-reviews:v2:${JSON.stringify([cursor ?? null, limit])}`,
				load
			);
	return { ...page, reviews: await withViewerLikes(page.reviews, viewerDid) };
}

async function loadRecentReviewsPage(cursor: string | undefined, limit: number) {
	const response = await contrail.get(WRITTEN_REVIEW_LIST_METHOD, {
		params: { cursor, limit, order: 'desc', profiles: true }
	});

	if (!response.ok) {
		throw new Error(`Could not load recent reviews from Contrail (${response.status})`);
	}

	const profiles = response.data.profiles ?? [];
	const reviews = response.data.records.flatMap((record) => {
		const author = getReviewAuthor(record.did, profiles);
		const review = reviewFromRecord(record, author);
		if (!review?.text.trim()) return [];

		return [{ ...review, cid: record.cid, viewerLikeUri: null }];
	});

	await fillMissingPosters(reviews.map((review) => review.media));
	return { reviews, cursor: response.data.cursor ?? null };
}

/**
 * Marks the reviews the viewer liked, with one small query for their likes of
 * these reviews. The reviews may come from a shared cache: this returns new
 * objects and never changes the ones passed in.
 */
export async function withViewerLikes<T extends ReviewCardModel>(
	reviews: T[],
	viewerDid?: Did | null
): Promise<T[]> {
	if (!viewerDid || !reviews.length) return reviews;
	const uris = [...new Set(reviews.map((review) => review.uri))];
	const likes = new Map<string, string>();
	for (let start = 0; start < uris.length; start += VIEWER_LIKES_BATCH) {
		const response = await contrail.get(VIEWER_LIKES_METHOD, {
			params: {
				actor: viewerDid,
				subjectUris: uris.slice(start, start + VIEWER_LIKES_BATCH) as ResourceUri[]
			}
		});
		if (!response.ok) throw new Error(`Could not load the viewer's likes (${response.status})`);
		for (const like of response.data.likes) {
			if (!likes.has(like.subjectUri)) likes.set(like.subjectUri, like.uri);
		}
	}
	return reviews.map((review) => ({ ...review, viewerLikeUri: likes.get(review.uri) ?? null }));
}

export async function getTopRatedMedia(signal?: AbortSignal): Promise<TopRatedMedia[]> {
	const response = await contrail.get(TOP_RATED_METHOD, signal ? { signal } : undefined);
	if (!response.ok) {
		throw new Error(`Could not load top-rated media from Contrail (${response.status})`);
	}

	return response.data.items.flatMap((item) => {
		const creativeWorkType = supportedCreativeWorkType(item.creativeWorkType);
		const score = Number(item.score);
		const weightedScore = Number(item.weightedScore);
		if (
			!creativeWorkType ||
			!Number.isSafeInteger(item.tmdbId) ||
			item.tmdbId < 1 ||
			!Number.isFinite(score) ||
			!Number.isFinite(weightedScore) ||
			!Number.isSafeInteger(item.count) ||
			item.count < 1
		) {
			return [];
		}

		return [
			{
				creativeWorkType,
				tmdbId: item.tmdbId,
				score,
				weightedScore,
				ratingCount: item.count
			}
		];
	});
}

export type MediaRatingSummary = {
	score: number | null;
	count: number;
	/** People per rating from 1 (half a star) to 10 (five stars); null without ratings. */
	histogram: number[] | null;
};

function toHistogram(value: unknown, count: number) {
	if (
		count < 1 ||
		!Array.isArray(value) ||
		value.length !== 10 ||
		!value.every((entry) => Number.isSafeInteger(entry) && entry >= 0)
	) {
		return null;
	}
	return value as number[];
}

export async function getMediaRatingSummary(
	tmdbId: number,
	creativeWorkType: SupportedCreativeWorkType,
	bypassCache = false,
	signal?: AbortSignal
): Promise<MediaRatingSummary> {
	const load = async () => {
		const response = await contrail.get(RATING_SUMMARY_METHOD, {
			params: { tmdbId, creativeWorkType },
			...(signal ? { signal } : {})
		});
		if (!response.ok) {
			throw new Error(`Could not load media rating summary from Contrail (${response.status})`);
		}

		const score = response.data.score === undefined ? null : Number(response.data.score);
		return {
			score: score !== null && Number.isFinite(score) ? score : null,
			count: response.data.count,
			histogram: toHistogram(response.data.histogram, response.data.count)
		};
	};
	if (bypassCache) return load();
	return cachePublicData(
		getPublicDataCache(PUBLIC_REVIEW_TTL),
		`contrail:rating-summary:v2:${creativeWorkType}:${tmdbId}`,
		load
	);
}

export async function getProfileReviewsPage({
	actor,
	cursor,
	limit,
	viewerDid,
	written = false
}: {
	actor: ActorIdentifier;
	cursor?: string;
	limit: number;
	viewerDid?: Did | null;
	/** Only reviews with text. */
	written?: boolean;
}): Promise<ReviewFeedPage> {
	const response = await contrail.get(written ? WRITTEN_REVIEW_LIST_METHOD : REVIEW_LIST_METHOD, {
		params: { actor, cursor, limit, order: 'desc', profiles: true }
	});
	if (!response.ok) {
		throw new Error(`Could not load profile reviews from Contrail (${response.status})`);
	}

	const profiles = response.data.profiles ?? [];
	const reviews = response.data.records.flatMap((record) => {
		const author = getReviewAuthor(record.did, profiles);
		const review = reviewFromRecord(record, author);
		return review ? [{ ...review, cid: record.cid, viewerLikeUri: null }] : [];
	});

	const [withLikes] = await Promise.all([
		withViewerLikes(reviews, viewerDid),
		fillMissingPosters(reviews.map((review) => review.media))
	]);
	return { reviews: withLikes, cursor: response.data.cursor ?? null };
}

type MediaReviewsQuery = {
	tmdbId: number;
	creativeWorkType: SupportedCreativeWorkType;
	cursor?: string;
	limit: number;
	viewerDid?: Did | null;
	/** Skip the shared cache (the viewer just wrote something). */
	fresh?: boolean;
};

export async function getMediaReviewsPage(query: MediaReviewsQuery): Promise<ReviewFeedPage> {
	const page = query.fresh
		? await loadMediaReviewsPage(query)
		: await cachePublicData(
				getPublicDataCache(PUBLIC_REVIEW_TTL),
				`contrail:media-reviews:v3:${JSON.stringify([
					query.creativeWorkType,
					query.tmdbId,
					query.cursor ?? null,
					query.limit
				])}`,
				() => loadMediaReviewsPage(query)
			);
	// The viewer's likes are added to a copy and never enter the shared cache.
	return { ...page, reviews: await withViewerLikes(page.reviews, query.viewerDid) };
}

/** Liked reviews shown before the newest ones on a title's first page. */
export const POPULAR_REVIEW_LIMIT = 6;

function toMediaReviews(
	records: ReviewListRecords.Record[],
	profiles: ReviewListRecords.ProfileEntry[],
	media: { tmdbId: number; creativeWorkType: SupportedCreativeWorkType }
): ReviewCardModel[] {
	return records.flatMap((record) => {
		const author = getReviewAuthor(record.did, profiles);
		const review = reviewFromRecord(record, author);
		if (
			!review?.text.trim() ||
			review.media.tmdbId !== media.tmdbId ||
			review.media.creativeWorkType !== media.creativeWorkType
		) {
			return [];
		}

		return [{ ...review, cid: record.cid, viewerLikeUri: null }];
	});
}

/**
 * Written reviews of a title. The first page starts with the most liked ones,
 * followed by the newest; the cursor continues the newest, and the page loader
 * skips reviews it already shows.
 */
async function loadMediaReviewsPage({
	tmdbId,
	creativeWorkType,
	cursor,
	limit
}: MediaReviewsQuery): Promise<ReviewFeedPage> {
	const params = {
		creativeWorkType,
		identifiersTmdbId: String(tmdbId),
		profiles: true
	};
	const [recent, popular] = await Promise.all([
		contrail.get(WRITTEN_REVIEW_LIST_METHOD, {
			params: { ...params, cursor, limit, order: 'desc' }
		}),
		cursor
			? null
			: contrail.get(WRITTEN_REVIEW_LIST_METHOD, {
					params: {
						...params,
						limit: POPULAR_REVIEW_LIMIT,
						sort: 'likesCount',
						order: 'desc',
						likesCountMin: 1
					}
				})
	]);
	if (!recent.ok) {
		throw new Error(`Could not load media reviews from Contrail (${recent.status})`);
	}
	if (popular && !popular.ok) {
		throw new Error(`Could not load popular media reviews from Contrail (${popular.status})`);
	}

	const media = { tmdbId, creativeWorkType };
	const popularReviews = popular
		? toMediaReviews(popular.data.records, popular.data.profiles ?? [], media)
		: [];
	const popularUris = new Set(popularReviews.map((review) => review.uri));
	const recentReviews = toMediaReviews(
		recent.data.records,
		recent.data.profiles ?? [],
		media
	).filter((review) => !popularUris.has(review.uri));

	return { reviews: [...popularReviews, ...recentReviews], cursor: recent.data.cursor ?? null };
}
