import type { ReviewCardModel } from '@atmo-dev/kit/watch-data';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { installTestCache } from '$lib/testing/cache';

const { getTmdbJson, getRecentReviewsPage, withViewerLikes } = vi.hoisted(() => ({
	getTmdbJson: vi.fn(),
	getRecentReviewsPage: vi.fn(),
	withViewerLikes: vi.fn(async (reviews: unknown[]) => reviews)
}));
vi.mock('$lib/tmdb-request.server', () => ({ getTmdbJson }));
vi.mock('$lib/reviews.server', () => ({ getRecentReviewsPage, withViewerLikes }));
vi.mock('@svelte-atproto/oauth/server/stores/cloudflare', () => ({ cloudflareKV: vi.fn() }));

import { pickCommunityReviews, toTrendingMedia } from './home.server';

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
			{ id: 1, media_type: 'movie', title: 'A', poster_path: '/a.jpg' },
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
			poster: { source: 'tmdb', path: '/a.jpg' }
		});
		expect(items[1]).toMatchObject({ tmdbId: 2, creativeWorkType: 'tv_show' });
		expect(items.map((item) => item.tmdbId)).not.toContain(3);
		expect(items.map((item) => item.tmdbId)).not.toContain(4);
		expect(items.map((item) => item.tmdbId)).not.toContain(5);
	});
});

describe('home loaders', () => {
	it('serves stale while one refresh runs, without restarting freshness on an edge hit', async () => {
		vi.useFakeTimers();
		onTestFinished(() => {
			vi.useRealTimers();
		});
		const page = (id: number) => ({
			results: [{ id, media_type: 'movie', title: 'A', poster_path: '/a.jpg' }]
		});
		getTmdbJson.mockResolvedValueOnce(page(1));
		vi.resetModules();
		const first = await import('./home.server');
		await first.getPopularThisWeek();
		await vi.advanceTimersByTimeAsync(6 * 3600_000 - 1);
		vi.resetModules();
		const { getPopularThisWeek } = await import('./home.server');
		const work: Promise<unknown>[] = [];
		const context = { waitUntil: (p: Promise<unknown>) => work.push(p) };
		await getPopularThisWeek(context);
		expect(work).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(1);
		const pending = Promise.withResolvers<ReturnType<typeof page>>();
		getTmdbJson.mockReturnValueOnce(pending.promise);
		for (const items of await Promise.all([
			getPopularThisWeek(context),
			getPopularThisWeek(context)
		])) {
			expect(items[0].tmdbId).toBe(1);
		}
		expect(work).toHaveLength(1);
		pending.resolve(page(2));
		await Promise.all(work);
		expect((await getPopularThisWeek(context))[0].tmdbId).toBe(2);
		expect(getTmdbJson).toHaveBeenCalledTimes(2);
	});

	it('keeps stale on failure or empty refresh, backs off, then enforces hard expiry', async () => {
		vi.useFakeTimers();
		onTestFinished(() => {
			vi.useRealTimers();
		});
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.resetModules();
		const { getPopularThisWeek } = await import('./home.server');
		getTmdbJson
			.mockResolvedValueOnce({
				results: [{ id: 1, media_type: 'movie', title: 'A', poster_path: '/a.jpg' }]
			})
			.mockRejectedValueOnce(new Error('down'))
			.mockResolvedValue({ results: [] });
		const original = await getPopularThisWeek();
		await vi.advanceTimersByTimeAsync(6 * 3600_000);
		expect(await getPopularThisWeek()).toEqual(original);
		expect(await getPopularThisWeek()).toEqual(original);
		expect(getTmdbJson).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(await getPopularThisWeek()).toEqual(original);
		await vi.advanceTimersByTimeAsync(14 * 60_000);
		expect(await getPopularThisWeek()).toEqual([]);
		expect(getTmdbJson).toHaveBeenCalledTimes(4);
	});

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
		expect(getRecentReviewsPage).toHaveBeenCalledWith({ limit: 50, fresh: false });
		expect(getTmdbJson).toHaveBeenCalledTimes(1);
		expect(getTmdbJson).toHaveBeenCalledWith('trending/all/week');

		await loadHome('did:plc:viewer');
		// The scanned feed is shared; only the picked reviews get the viewer's likes.
		expect(getRecentReviewsPage).toHaveBeenLastCalledWith({ limit: 50, fresh: false });
		expect(withViewerLikes).toHaveBeenLastCalledWith([], 'did:plc:viewer');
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

function review(n: number, author: string, containsSpoilers = false): ReviewCardModel {
	return {
		uri: `at://${author}/social.popfeed.feed.review/r${n}`,
		createdAt: '2026-12-01T00:00:00.000Z',
		author: { did: author, handle: `${author}.test` },
		media: { tmdbId: n, creativeWorkType: 'movie', title: `Film ${n}`, poster: null },
		rating: 8,
		isRevisit: false,
		text: `Review ${n}`,
		containsSpoilers,
		likeCount: 0,
		commentCount: 0
	};
}

describe('pickCommunityReviews', () => {
	it('keeps the newest review per person, skips spoilers, and stops at five', () => {
		const feed = [
			review(1, 'did:plc:a'),
			review(2, 'did:plc:a'),
			review(3, 'did:plc:b', true),
			review(4, 'did:plc:b'),
			review(5, 'did:plc:c'),
			review(6, 'did:plc:d'),
			review(7, 'did:plc:e'),
			review(8, 'did:plc:f')
		];
		expect(pickCommunityReviews(feed).map((r) => r.uri.match(/r(\d+)$/)?.[1])).toEqual([
			'1',
			'4',
			'5',
			'6',
			'7'
		]);
	});

	it('returns fewer when the window has fewer people', () => {
		expect(pickCommunityReviews([review(1, 'did:plc:a'), review(2, 'did:plc:a')])).toHaveLength(1);
	});

	it('is what getCommunityReviews returns, with the scanned page cursor', async () => {
		getRecentReviewsPage.mockResolvedValue({
			reviews: [
				review(1, 'did:plc:a'),
				review(2, 'did:plc:a', false),
				review(3, 'did:plc:b', true)
			],
			cursor: 'after-50'
		});
		vi.resetModules();
		const { getCommunityReviews } = await import('./home.server');
		const page = await getCommunityReviews();
		expect(page.reviews.map((r) => r.uri)).toEqual([review(1, 'did:plc:a').uri]);
		expect(page.cursor).toBe('after-50');
	});
});
