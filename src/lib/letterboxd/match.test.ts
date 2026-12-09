import { describe, expect, it } from 'vitest';
import { findTitle, shortTitle, type TitleKind, type TitleResult, type TitleSearch } from './match';

type Film = TitleResult & { kind?: TitleKind; firstYear?: number; releaseYears?: number[] };

/**
 * A small TMDB: `search` matches titles containing every word of the query;
 * a year filter uses the first release (or any release with `anyRelease`).
 * `date` is what TMDB shows, which may be one country's later release.
 */
function fakeTmdb(films: Film[], alternatives: Record<number, string[]> = {}) {
	const calls: string[] = [];
	const api: TitleSearch = {
		async search(kind, query, year, anyRelease) {
			calls.push(`${kind}:${query}:${year ?? ''}${anyRelease ? ':any' : ''}`);
			const words = query.toLowerCase().split(/\W+/).filter(Boolean);
			return films.filter((film) => {
				if ((film.kind ?? 'movie') !== kind) return false;
				const text = `${film.title} ${film.originalTitle ?? ''}`.toLowerCase();
				if (!words.every((word) => text.includes(word))) return false;
				if (!year) return true;
				const first = film.firstYear ?? Number(film.date?.slice(0, 4));
				return anyRelease ? [first, ...(film.releaseYears ?? [])].includes(year) : first === year;
			});
		},
		async alternativeTitles(_kind, id) {
			calls.push(`alt:${id}`);
			return alternatives[id] ?? [];
		}
	};
	return { api, calls };
}

describe('findTitle', () => {
	it('matches the same title first released that year, ahead of other years', async () => {
		const { api } = fakeTmdb([
			{ id: 690, title: 'Pickpocket', date: '1959-12-16' },
			{ id: 52103, title: 'Pickpocket', originalTitle: '小武', date: '1997-08-01' }
		]);
		expect(await findTitle(api, 'Pickpocket', 1997)).toMatchObject({ tmdbId: 52103, exact: true });
		expect(await findTitle(api, 'Pickpocket', 1959)).toMatchObject({ tmdbId: 690, exact: true });
	});

	it('takes TMDB’s order in that year, not a country’s release date', async () => {
		// TMDB shows a US date years later for the right film.
		const { api } = fakeTmdb([
			{ id: 18329, title: 'Happy Together', date: '2017-01-04', firstYear: 1997 },
			{ id: 734165, title: 'Happy Together', date: '1997-09-06' }
		]);
		expect(await findTitle(api, 'Happy Together', 1997)).toMatchObject({ tmdbId: 18329 });
	});

	it('finds a film released another way in the Letterboxd year (festival years)', async () => {
		const { api } = fakeTmdb([
			{ id: 57564, title: 'Rebels of the Neon God', date: '1994-08-04', releaseYears: [1992] }
		]);
		expect(await findTitle(api, 'Rebels of the Neon God', 1992)).toMatchObject({
			tmdbId: 57564,
			exact: true
		});
	});

	it('accepts the same title up to three years off, as a guess when more than one', async () => {
		const { api } = fakeTmdb([
			{ id: 426734, title: 'Knife in the Clear Water', date: '2018-04-04' },
			{ id: 1, title: 'Old Film', date: '2001-01-01' }
		]);
		expect(await findTitle(api, 'Knife in the Clear Water', 2016)).toMatchObject({
			tmdbId: 426734,
			exact: false
		});
		expect(await findTitle(api, 'Knife in the Clear Water', 2017)).toMatchObject({ exact: true });
		expect(await findTitle(api, 'Old Film', 1996)).toBeNull();
	});

	it('is sure when the original or an alternative title matches', async () => {
		const { api } = fakeTmdb(
			[
				{
					id: 81,
					title: 'Warriors of the Wind',
					originalTitle: 'Kaze no Tani',
					date: '1984-03-11'
				},
				{ id: 13576, title: "Michael Jackson's This Is It", date: '2009-10-28' }
			],
			{ 81: ['Nausicaä of the Valley of the Wind'], 13576: ['This Is It'] }
		);
		// The fake search finds "Warriors of the Wind" for "Wind" only.
		const nausicaa = await findTitle(
			{
				...api,
				search: (kind, query, year, any) =>
					api.search(
						kind,
						query === 'Nausicaä of the Valley of the Wind' ? 'Wind' : query,
						year,
						any
					)
			},
			'Nausicaä of the Valley of the Wind',
			1984
		);
		expect(nausicaa).toMatchObject({ tmdbId: 81, exact: true });
		expect(await findTitle(api, 'This Is It', 2009)).toMatchObject({ tmdbId: 13576, exact: true });
		expect(await findTitle(api, 'Kaze no Tani', 1984)).toMatchObject({ tmdbId: 81, exact: true });
	});

	it('retries the part before a comma when the full title finds nothing, keeping the full title', async () => {
		const { api, calls } = fakeTmdb([
			{ id: 308191, title: 'Around Jeanne Dielman', date: '1975-01-01' },
			{
				id: 44012,
				title: 'Jeanne Dielman, 23, quai du Commerce, 1080 Bruxelles',
				date: '1976-01-21'
			}
		]);
		const slow = {
			...api,
			// TMDB finds nothing for the long title itself.
			search: (kind: TitleKind, query: string, year?: number, any?: boolean) =>
				query.includes('Bruxelles') ? Promise.resolve([]) : api.search(kind, query, year, any)
		};
		expect(
			await findTitle(slow, 'Jeanne Dielman, 23, quai du Commerce, 1080 Bruxelles', 1975)
		).toMatchObject({
			tmdbId: 44012,
			exact: true
		});
		expect(calls).toContain('movie:Jeanne Dielman:');
		expect(shortTitle('Dune: Part Two')).toBe('Dune');
		expect(shortTitle('Up')).toBeNull();
	});

	it('falls back to a show with the same title instead of a movie guess', async () => {
		const { api } = fakeTmdb([
			{ id: 16858, title: 'All That Jazz', date: '1979-12-16' },
			{ id: 352467, title: 'Jazz War', date: '2001-10-26' },
			{ id: 20861, title: 'Jazz', date: '2001-01-09', kind: 'tv_show' },
			{ id: 87739, title: "The Queen's Gambit", date: '2020-10-23', kind: 'tv_show' },
			{ id: 784047, title: "Creating The Queen's Gambit", date: '2021-01-10' }
		]);
		expect(await findTitle(api, 'Jazz', 2001)).toMatchObject({
			tmdbId: 20861,
			creativeWorkType: 'tv_show',
			exact: true
		});
		expect(await findTitle(api, "The Queen's Gambit", 2020)).toMatchObject({
			tmdbId: 87739,
			creativeWorkType: 'tv_show'
		});
	});

	it('keeps the top movie of that year as a guess when nothing has the title', async () => {
		const { api } = fakeTmdb([{ id: 5, title: 'Jazz War', date: '2001-10-26' }]);
		expect(await findTitle(api, 'Jazz', 2001)).toMatchObject({
			tmdbId: 5,
			creativeWorkType: 'movie',
			exact: false
		});
		expect(await findTitle(api, 'Nothing Like It', 2001)).toBeNull();
	});
});
