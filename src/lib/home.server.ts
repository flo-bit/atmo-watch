import type { MediaSummary, ReviewCardModel } from '@atmo-dev/kit/watch-data';
import type { Did } from '@atcute/lexicons';
import { readPublicDataCache, writePublicDataCache, getPublicDataCache } from '$lib/cache.server';
import { getRecentReviewsPage, withViewerLikes } from '$lib/reviews.server';
import { getTmdbJson } from '$lib/tmdb-request.server';
import type { ReviewFeedPage } from '$lib/types';

const TRENDING_TTL = 6 * 60 * 60;
const TRENDING_LIMIT = 10;
export const COMMUNITY_REVIEW_LIMIT = 5;

type TrendingResult = {
	id: number;
	media_type: string;
	title?: string;
	name?: string;
	poster_path?: string | null;
	adult?: boolean;
};

export function toTrendingMedia(results: readonly TrendingResult[]): MediaSummary[] {
	return results
		.flatMap((result): MediaSummary[] => {
			if (result.adult || !result.poster_path) return [];
			if (result.media_type !== 'movie' && result.media_type !== 'tv') return [];
			const title = result.title ?? result.name;
			if (!title) return [];
			return [
				{
					tmdbId: result.id,
					creativeWorkType: result.media_type === 'tv' ? 'tv_show' : 'movie',
					title,
					poster: { source: 'tmdb', path: result.poster_path }
				}
			];
		})
		.slice(0, TRENDING_LIMIT);
}

// Only the public, fixed-US trending row. Never includes reviews, viewer state,
// availability or curated artwork. Keep absolute timestamps across isolate fills.
const STALE_SECONDS = 15 * 60;
const TRENDING_KEY = 'tmdb:trending:week:v2';
const trendingCache = getPublicDataCache(TRENDING_TTL + STALE_SECONDS);
type Trending = { items: MediaSummary[]; freshUntil: number };
let refreshAfter = 0;

async function refreshTrending() {
	try {
		const page = await getTmdbJson<{ results: TrendingResult[] }>('trending/all/week');
		const items = toTrendingMedia(page.results);
		if (items.length) {
			await writePublicDataCache(trendingCache, TRENDING_KEY, {
				items,
				freshUntil: Date.now() + TRENDING_TTL * 1000
			} satisfies Trending);
		}
		return items;
	} catch (cause) {
		console.warn('Could not load trending titles from TMDB', cause);
		return [];
	}
}

export async function getPopularThisWeek(context?: {
	waitUntil(work: Promise<unknown>): void;
}): Promise<MediaSummary[]> {
	const entry = await readPublicDataCache<Trending>(trendingCache, TRENDING_KEY);
	const now = Date.now();
	if (!entry || now >= entry.freshUntil + STALE_SECONDS * 1000) return refreshTrending();
	if (now < entry.freshUntil || now < refreshAfter) return entry.items;

	// A Worker cannot await another request's I/O. Share only a short lease
	// (also backs off errors and expires even if the request was cancelled).
	refreshAfter = now + 60_000;
	const work = refreshTrending();
	if (context) {
		try {
			context.waitUntil(work);
			return entry.items;
		} catch {
			// If the adapter cannot extend the request, finish the bounded read here.
		}
	}
	const refreshed = await work;
	return refreshed.length ? refreshed : entry.items;
}

/** How many recent written reviews to scan to find a varied handful. */
export const COMMUNITY_REVIEW_SCAN = 50;

/** The newest reviews without spoilers, at most one per person. */
export function pickCommunityReviews(
	reviews: readonly ReviewCardModel[],
	limit = COMMUNITY_REVIEW_LIMIT
): ReviewCardModel[] {
	const authors = new Set<string>();
	const picked: ReviewCardModel[] = [];
	for (const review of reviews) {
		if (picked.length >= limit) break;
		if (review.containsSpoilers || authors.has(review.author.did)) continue;
		authors.add(review.author.did);
		picked.push(review);
	}
	return picked;
}

/**
 * A few recent written reviews from different people, without spoilers. The
 * feed is cached for a minute for everyone (`fresh` skips that); `viewerDid`
 * only adds the viewer's own like state. The cursor continues the unfiltered
 * feed after the scanned window.
 */
export async function getCommunityReviews(
	viewerDid?: Did | null,
	fresh = false
): Promise<ReviewFeedPage> {
	try {
		const page = await getRecentReviewsPage({ limit: COMMUNITY_REVIEW_SCAN, fresh });
		// Likes only for the handful shown, not the whole scanned window.
		const reviews = await withViewerLikes(pickCommunityReviews(page.reviews), viewerDid);
		return { reviews, cursor: page.cursor };
	} catch (cause) {
		console.error('Could not load recent reviews from Contrail', cause);
		return { reviews: [], cursor: null };
	}
}
