import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('$lib/contrail-client.server', () => ({ contrail: { get: mocks.get } }));

import { rankWatchlists } from './together';
import { getActorLibrary } from './watched.server';

const did = 'did:plc:viewer';
const listUri = (rkey: string) => `at://${did}/social.popfeed.feed.list/${rkey}`;
const ok = (records: unknown[]) => ({ ok: true, data: { records } });
const item = (creativeWorkType: string, tmdbId: string) => ({
	value: { creativeWorkType, identifiers: { tmdbId } }
});
const review = (creativeWorkType: string, tmdbId: string, rating: number, createdAt: string) => ({
	uri: `at://${did}/social.popfeed.feed.review/${tmdbId}-${createdAt}`,
	did,
	value: {
		creativeWorkType,
		identifiers: { tmdbId },
		title: `Title ${tmdbId}`,
		rating,
		createdAt,
		posterUrl: `https://image.tmdb.org/t/p/w500/${tmdbId}.jpg`
	}
});

beforeEach(() => {
	vi.clearAllMocks();
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('library', () => {
	it('combines watched lists and ratings, ignoring other lists', async () => {
		mocks.get.mockImplementation((method: string, { params }: { params: { listUri?: string } }) => {
			if (method === 'watch.atmo.list.listRecords') {
				return ok([
					{ uri: listUri('watched'), value: { name: 'Seen', listType: 'watched' } },
					{ uri: listUri('legacy'), value: { name: 'Watched Shows' } },
					{ uri: listUri('watchlist'), value: { name: 'Later', listType: 'watchlist' } }
				]);
			}
			if (method === 'watch.atmo.listItem.listRecords') {
				if (params.listUri === listUri('watched')) return ok([item('movie', '603')]);
				if (params.listUri === listUri('legacy')) return ok([item('tv_show', '1396')]);
				return ok([item('movie', '999')]);
			}
			return ok([
				review('movie', '27205', 8, '2026-01-01T00:00:00.000Z'),
				review('book', '5', 10, '2026-01-01T00:00:00.000Z'),
				review('movie', 'nope', 10, '2026-01-01T00:00:00.000Z')
			]);
		});

		const { watched, watchlist } = await getActorLibrary(did);
		expect([...watched].sort()).toEqual(['movie:27205', 'movie:603', 'tv_show:1396']);
		expect(watchlist).toEqual([]);
	});

	it('lists rated titles best first, newest first within a rating, once each', async () => {
		mocks.get.mockImplementation((method: string) =>
			method === 'watch.atmo.review.listRecords'
				? ok([
						review('movie', '1', 6, '2026-03-01T00:00:00.000Z'),
						review('tv_show', '2', 10, '2026-01-01T00:00:00.000Z'),
						review('movie', '3', 10, '2026-02-01T00:00:00.000Z'),
						review('movie', '1', 9, '2026-01-01T00:00:00.000Z')
					])
				: ok([])
		);

		const { rated } = await getActorLibrary(did);
		expect(rated.map((media) => `${media.creativeWorkType}:${media.tmdbId}`)).toEqual([
			'movie:3',
			'tv_show:2',
			'movie:1'
		]);
		expect(rated[0]).toMatchObject({ title: 'Title 3', poster: { source: 'remote' } });
	});

	it('keeps what it could load when one lookup fails', async () => {
		mocks.get.mockImplementation((method: string) =>
			method === 'watch.atmo.review.listRecords'
				? ok([review('movie', '27205', 8, '2026-01-01T00:00:00.000Z')])
				: { ok: false, status: 500 }
		);

		const { watched, rated } = await getActorLibrary(did);
		expect([...watched]).toEqual(['movie:27205']);
		expect(rated).toHaveLength(1);
	});
});

describe('watchlist and liked titles', () => {
	const saved = (tmdbId: string) => ({
		did,
		value: {
			creativeWorkType: 'movie',
			identifiers: { tmdbId },
			title: `Title ${tmdbId}`,
			posterUrl: `https://image.tmdb.org/t/p/w500/${tmdbId}.jpg`
		}
	});

	it('reads watchlists from either app and drops what was already watched or rated', async () => {
		mocks.get.mockImplementation((method: string, { params }: { params: { listUri?: string } }) => {
			if (method === 'watch.atmo.list.listRecords') {
				return ok([
					{
						uri: listUri('movies'),
						value: { name: 'Movie Watchlist', listType: 'movie_watchlist' }
					},
					{ uri: listUri('untyped'), value: { name: 'My watchlist' } },
					{ uri: listUri('seen'), value: { name: 'Watched Movies', listType: 'watched_movies' } },
					{ uri: listUri('other'), value: { name: 'Favourites', listType: 'default' } }
				]);
			}
			if (method === 'watch.atmo.listItem.listRecords') {
				if (params.listUri === listUri('movies')) return ok([saved('1'), saved('2'), saved('3')]);
				if (params.listUri === listUri('untyped')) return ok([saved('2'), saved('4')]);
				if (params.listUri === listUri('seen')) return ok([item('movie', '3')]);
				return ok([saved('9')]);
			}
			return ok([review('movie', '4', 5, '2026-01-01T00:00:00.000Z')]);
		});

		const { watchlist } = await getActorLibrary(did);
		expect(watchlist.map((media) => media.tmdbId)).toEqual([1, 2]);
	});

	it('counts a shared watchlist title even when its only poster URL is unsupported', async () => {
		const shared = saved('2');
		shared.value.posterUrl = 'https://example.com/poster.jpg';
		mocks.get.mockImplementation((method: string) => {
			if (method === 'watch.atmo.list.listRecords') {
				return ok([{ uri: listUri('later'), value: { name: 'Later', listType: 'watchlist' } }]);
			}
			if (method === 'watch.atmo.listItem.listRecords') return ok([saved('1'), shared]);
			return ok([]);
		});

		const { watchlist, watched } = await getActorLibrary(did);
		expect(watchlist[1]).toMatchObject({ tmdbId: 2, title: 'Title 2', poster: null });
		const other = [
			{ creativeWorkType: 'movie', tmdbId: 2, title: 'Title 2', poster: null }
		] as const;
		const ranked = rankWatchlists([watchlist, other], watched);
		expect(ranked.map((media) => media.tmdbId)).toEqual([2, 1]);
	});

	it('counts only well-rated titles as liked', async () => {
		mocks.get.mockImplementation((method: string) =>
			method === 'watch.atmo.review.listRecords'
				? ok([
						review('movie', '1', 6, '2026-03-01T00:00:00.000Z'),
						review('movie', '2', 7, '2026-01-01T00:00:00.000Z'),
						review('movie', '3', 10, '2026-02-01T00:00:00.000Z')
					])
				: ok([])
		);

		const { liked, rated } = await getActorLibrary(did);
		expect(liked.map((media) => media.tmdbId)).toEqual([3, 2]);
		expect(rated).toHaveLength(3);
	});

	it('uses the latest log per title and ignores unrated written reviews', async () => {
		mocks.get.mockImplementation((method: string) =>
			method === 'watch.atmo.review.listRecords'
				? ok([
						// Newest first, as the index returns them.
						review('movie', '1', 4, '2026-05-01T12:00:00.000Z'),
						review('movie', '2', 0, '2026-04-01T12:00:00.000Z'),
						review('movie', '1', 10, '2025-01-01T12:00:00.000Z'),
						review('movie', '2', 9, '2024-01-01T12:00:00.000Z')
					])
				: ok([])
		);

		const { liked, rated, watched } = await getActorLibrary(did);
		// Film 1 was rewatched and rated down to 4; film 2 keeps its 9.
		expect(rated.map((media) => media.tmdbId)).toEqual([2, 1]);
		expect(liked.map((media) => media.tmdbId)).toEqual([2]);
		expect([...watched].sort()).toEqual(['movie:1', 'movie:2']);
	});
});
