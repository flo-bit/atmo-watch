import type { MediaSummary, ReviewCardModel } from '@atmo-dev/kit/watch-data';
import type { Did } from '@atcute/lexicons';
import { cachePublicData, getPublicDataCache } from '$lib/cache.server';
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

/** Movies and shows trending this week. Public, so it is cached for everyone. */
export function getPopularThisWeek(): Promise<MediaSummary[]> {
	return cachePublicData(
		getPublicDataCache(TRENDING_TTL),
		'tmdb:trending:week:v1',
		async () => {
			try {
				const page = await getTmdbJson<{ results: TrendingResult[] }>('trending/all/week');
				return toTrendingMedia(page.results);
			} catch (cause) {
				console.warn('Could not load trending titles from TMDB', cause);
				return [];
			}
		},
		// A failed fetch must not hide the row for six hours.
		(items) => items.length > 0
	);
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
