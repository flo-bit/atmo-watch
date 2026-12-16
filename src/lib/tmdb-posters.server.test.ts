import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', () => ({ env: { TMDB_ACCESS_TOKEN: 'header.payload.signature' } }));

import { fillMissingPosters } from './tmdb-posters.server';
import type { MediaSummary } from '@atmo-dev/kit/watch-data';

afterEach(() => vi.unstubAllGlobals());

function item(tmdbId: number, extra: Partial<MediaSummary> = {}): MediaSummary {
	return { creativeWorkType: 'movie', tmdbId, title: `Film ${tmdbId}`, poster: null, ...extra };
}

describe('fillMissingPosters', () => {
	it('fills missing posters and years once per title, leaving own posters alone', async () => {
		const fetcher = vi.fn(async (url: URL) =>
			Response.json(
				url.pathname.endsWith('/tv/1002')
					? { name: 'Show', poster_path: '/show.jpg', first_air_date: '2019-04-01' }
					: { title: 'Film', poster_path: '/film.jpg', release_date: '2001-05-01' }
			)
		);
		vi.stubGlobal('fetch', fetcher);
		const own = item(1000, { poster: { source: 'remote', url: 'https://example.com/p.jpg' } });
		const first = item(1001);
		const again = item(1001, { year: '1999' });
		// popfeed's own list items may have only the id.
		const show = item(1002, { creativeWorkType: 'tv_show', title: '' });

		await fillMissingPosters([own, first, again, show]);

		expect(fetcher).toHaveBeenCalledTimes(2);
		expect(own.poster).toEqual({ source: 'remote', url: 'https://example.com/p.jpg' });
		expect(first).toMatchObject({ poster: { source: 'tmdb', path: '/film.jpg' }, year: '2001' });
		expect(again).toMatchObject({ poster: { source: 'tmdb', path: '/film.jpg' }, year: '1999' });
		expect(show).toMatchObject({
			title: 'Show',
			poster: { source: 'tmdb', path: '/show.jpg' },
			year: '2019'
		});
		expect(first.title).toBe('Film 1001');

		// Cached: a second page with the same title does not ask TMDB again.
		const later = item(1001);
		await fillMissingPosters([later]);
		expect(fetcher).toHaveBeenCalledTimes(2);
		expect(later.poster).toEqual({ source: 'tmdb', path: '/film.jpg' });
	});

	it('keeps the placeholder when TMDB has no poster or fails', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: URL) => {
				if (url.pathname.endsWith('/2001')) return Response.json({ poster_path: null });
				if (url.pathname.endsWith('/2002')) return Response.json({}, { status: 404 });
				if (url.pathname.endsWith('/2004'))
					return Response.json({ adult: true, title: 'Adult', poster_path: '/adult.jpg' });
				throw new Error('offline');
			})
		);
		const items = [item(2001), item(2002), item(2003), item(2004, { title: '' })];

		await expect(fillMissingPosters(items)).resolves.toBeUndefined();
		expect(items.map((entry) => entry.poster)).toEqual([null, null, null, null]);
		expect(items[3].title).toBe('');
	});

	it('does nothing when every title has a poster', async () => {
		const fetcher = vi.fn();
		vi.stubGlobal('fetch', fetcher);
		await fillMissingPosters([item(3001, { poster: { source: 'tmdb', path: '/x.jpg' } })]);
		expect(fetcher).not.toHaveBeenCalled();
	});
});
