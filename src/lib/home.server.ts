import type { Did } from '@atcute/lexicons';
import { cachePublicData, getPublicDataCache } from '$lib/cache.server';
import { getRecentReviewsPage } from '$lib/reviews.server';
import { getTmdbJson } from '$lib/tmdb-request.server';
import type { MediaImage, MediaSummary, ReviewFeedPage } from '$lib/types';

const TRENDING_TTL = 6 * 60 * 60;
const TRENDING_LIMIT = 10;
export const COMMUNITY_REVIEW_LIMIT = 5;

export type TrendingMedia = MediaSummary & { backdrop: MediaImage | null };

type TrendingResult = {
	id: number;
	media_type: string;
	title?: string;
	name?: string;
	poster_path?: string | null;
	backdrop_path?: string | null;
	adult?: boolean;
};

export function toTrendingMedia(results: readonly TrendingResult[]): TrendingMedia[] {
	return results
		.flatMap((result): TrendingMedia[] => {
			if (result.adult || !result.poster_path) return [];
			if (result.media_type !== 'movie' && result.media_type !== 'tv') return [];
			const title = result.title ?? result.name;
			if (!title) return [];
			return [
				{
					tmdbId: result.id,
					creativeWorkType: result.media_type === 'tv' ? 'tv_show' : 'movie',
					title,
					poster: { source: 'tmdb', path: result.poster_path },
					backdrop: result.backdrop_path ? { source: 'tmdb', path: result.backdrop_path } : null
				}
			];
		})
		.slice(0, TRENDING_LIMIT);
}

/** Movies and shows trending this week. Public, so it is cached for everyone. */
export function getPopularThisWeek(): Promise<TrendingMedia[]> {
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

/**
 * A few recent written reviews from everyone. Not cached; `viewerDid` only adds
 * the viewer's own like state.
 */
export async function getCommunityReviews(viewerDid?: Did | null): Promise<ReviewFeedPage> {
	try {
		return await getRecentReviewsPage({ limit: COMMUNITY_REVIEW_LIMIT, viewerDid });
	} catch (cause) {
		console.error('Could not load recent reviews from Contrail', cause);
		return { reviews: [], cursor: null };
	}
}
