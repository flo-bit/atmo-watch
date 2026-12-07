import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installTestCache } from '$lib/testing/cache';

const { getTmdbJson, getRecentReviewsPage } = vi.hoisted(() => ({
	getTmdbJson: vi.fn(),
	getRecentReviewsPage: vi.fn()
}));
vi.mock('$lib/tmdb-request.server', () => ({ getTmdbJson }));
vi.mock('$lib/reviews.server', () => ({ getRecentReviewsPage }));
vi.mock('@svelte-atproto/oauth/server/stores/cloudflare', () => ({ cloudflareKV: vi.fn() }));

import { toTrendingMedia } from './home.server';

// The public cache keeps a module-level memory layer; start each load test fresh.
async function freshLoad() {
	vi.resetModules();
	const home = await import('./home.server');
	return async (viewerDid?: `did:${string}:${string}`) => {
		const [popularThisWeek, recentReviews] = await Promise.all([
			home.getPopularThisWeek(),
			home.getCommunityReviews(viewerDid)
		]);
		return { popularThisWeek, recentReviews };
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	installTestCache();
});

describe('toTrendingMedia', () => {
	it('keeps movies and shows with posters, capped at ten', () => {
		const results = [
			{ id: 1, media_type: 'movie', title: 'A', poster_path: '/a.jpg', backdrop_path: '/ab.jpg' },
			{ id: 2, media_type: 'tv', name: 'B', poster_path: '/b.jpg' },
			{ id: 3, media_type: 'person', name: 'C', poster_path: '/c.jpg' },
			{ id: 4, media_type: 'movie', title: 'D', poster_path: null },
			{ id: 5, media_type: 'movie', title: 'E', poster_path: '/e.jpg', adult: true },
			...Array.from({ length: 12 }, (_, i) => ({
				id: 10 + i,
				media_type: 'movie',
				title: `M${i}`,
				poster_path: `/m${i}.jpg`
			}))
		];
		const items = toTrendingMedia(results);
		expect(items).toHaveLength(10);
		expect(items[0]).toEqual({
			tmdbId: 1,
			creativeWorkType: 'movie',
			title: 'A',
			poster: { source: 'tmdb', path: '/a.jpg' },
			backdrop: { source: 'tmdb', path: '/ab.jpg' }
		});
		expect(items[1]).toMatchObject({ tmdbId: 2, creativeWorkType: 'tv_show', backdrop: null });
		expect(items.map((item) => item.tmdbId)).not.toContain(3);
		expect(items.map((item) => item.tmdbId)).not.toContain(4);
		expect(items.map((item) => item.tmdbId)).not.toContain(5);
	});
});

describe('home loaders', () => {
	it('loads a handful of reviews without a viewer and caches trending titles', async () => {
		getTmdbJson.mockResolvedValue({
			results: [{ id: 1, media_type: 'movie', title: 'A', poster_path: '/a.jpg' }]
		});
		getRecentReviewsPage.mockResolvedValue({ reviews: [], cursor: 'next' });
		const loadHome = await freshLoad();

		const first = await loadHome();
		await loadHome();

		expect(first.popularThisWeek).toHaveLength(1);
		expect(first.recentReviews).toEqual({ reviews: [], cursor: 'next' });
		expect(getRecentReviewsPage).toHaveBeenCalledWith({ limit: 5, viewerDid: undefined });
		expect(getTmdbJson).toHaveBeenCalledTimes(1);
		expect(getTmdbJson).toHaveBeenCalledWith('trending/all/week');

		await loadHome('did:plc:viewer');
		expect(getRecentReviewsPage).toHaveBeenLastCalledWith({
			limit: 5,
			viewerDid: 'did:plc:viewer'
		});
		// Trending stays shared: the signed-in load reuses the same cached list.
		expect(getTmdbJson).toHaveBeenCalledTimes(1);
	});

	it('degrades to empty sections and does not cache a failed trending fetch', async () => {
		getTmdbJson.mockRejectedValue(new Error('down'));
		getRecentReviewsPage.mockRejectedValue(new Error('down'));
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const loadHome = await freshLoad();

		expect(await loadHome()).toEqual({
			popularThisWeek: [],
			recentReviews: { reviews: [], cursor: null }
		});
		await loadHome();
		expect(getTmdbJson).toHaveBeenCalledTimes(2);
	});
});
