import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseCsv } from './csv';
import { filmKey, LetterboxdExportError, readLetterboxdExport } from './export';
import { exportFilms, planImport, type FilmMatch } from './plan';
import { buildImportListItem, buildImportReview, importRkey, watchedAt } from './records';

const fixture = readFileSync(new URL('./fixtures/letterboxd-export.zip', import.meta.url));

const TMDB: Record<string, number> = {
	'Past Lives|2023': 666277,
	'The Matrix|1999': 603,
	'Crouching Tiger, Hidden Dragon|2000': 146,
	'Aftersun|2022': 965150,
	'Perfect Days|2023': 976893,
	'Paddington 2|2017': 346648,
	'Spirited Away|2001': 129,
	'Seven Samurai|1954': 346,
	'Dune: Part Two|2024': 693134
};

async function load() {
	const data = await readLetterboxdExport(fixture);
	const matches: Record<string, FilmMatch | null> = {};
	for (const film of exportFilms(data)) {
		const id = TMDB[`${film.name}|${film.year}`];
		matches[filmKey(film)] = id ? { tmdbId: id, title: film.name } : null;
	}
	return { data, matches };
}

const metadata = { title: 'Past Lives', backdrop: null, genres: ['Drama'], imdbId: 'tt13238346' };

describe('csv', () => {
	it('handles quotes, doubled quotes, commas and newlines in fields', () => {
		expect(parseCsv('a,b\r\n"x, y","say ""hi""\nthere"\n')).toEqual([
			['a', 'b'],
			['x, y', 'say "hi"\nthere']
		]);
	});
});

describe('letterboxd export', () => {
	it('reads the zip and joins reviews to their diary rows', async () => {
		const { data } = await load();
		expect(data.logs).toHaveLength(7);
		const pastLives = data.logs.find((log) => log.name === 'Past Lives');
		expect(pastLives).toMatchObject({
			watchedDate: '2024-01-02',
			rating: 4.5,
			rewatch: false,
			tags: ['cinema', 'a24']
		});
		expect(pastLives?.review).toContain('"In-yun"');
		expect(pastLives?.review).toContain('\n\nSecond paragraph.');
		expect(data.logs.filter((log) => log.name === 'The Matrix').map((log) => log.rewatch)).toEqual([
			true,
			true
		]);
		expect(data.ratings).toHaveLength(4);
		expect(data.watched).toHaveLength(7);
		expect(data.watchlist).toHaveLength(2);
		expect(data.likes).toBe(1);
	});

	it('rejects files that are not a Letterboxd export', async () => {
		await expect(readLetterboxdExport(new TextEncoder().encode('nope'))).rejects.toBeInstanceOf(
			LetterboxdExportError
		);
	});
});

describe('import plan', () => {
	it('maps diary, ratings, watched and watchlist to records', async () => {
		const { data, matches } = await load();
		const plan = planImport(data, matches);

		expect(plan.unmatched).toEqual([{ name: 'Zzyzx Unmatchable Film', year: 1888 }]);
		expect(plan.likes).toBe(1);
		expect(plan.counts).toEqual({
			diary: 5, // 6 matched diary rows minus Aftersun (unrated, no text)
			ratings: 1, // Paddington 2 has a rating but no diary row
			reviews: 2,
			watched: 2, // Aftersun (diary, unrated) and Spirited Away (watched only)
			watchlist: 2,
			existing: 0
		});

		const reviews = plan.items.filter((item) => item.kind === 'review');
		expect(reviews.map((item) => [item.tmdbId, item.date, item.rating])).toEqual([
			[666277, '2024-01-02', 9],
			[603, '2024-02-10', 10],
			[146, '2024-03-09', 7],
			[976893, '2024-04-01', 0], // written review without a rating
			[603, '2024-05-12', 8],
			[346648, '2023-08-21', 10]
		]);
		expect(plan.items.find((item) => item.kind === 'watched' && item.tmdbId === 965150)).toEqual({
			kind: 'watched',
			tmdbId: 965150,
			title: 'Aftersun',
			date: '2024-03-19'
		});
	});

	it('skips what already exists, so running twice adds nothing', async () => {
		const { data, matches } = await load();
		const first = planImport(data, matches);
		const existing = {
			reviews: first.items.flatMap((item) =>
				item.kind === 'review' ? [`${item.tmdbId}|${item.date}`] : []
			),
			watched: first.items.flatMap((item) =>
				item.kind === 'watched' ? [String(item.tmdbId)] : []
			),
			watchlist: first.items.flatMap((item) =>
				item.kind === 'watchlist' ? [String(item.tmdbId)] : []
			)
		};
		const second = planImport(data, matches, existing);
		expect(second.items).toEqual([]);
		expect(second.counts.existing).toBe(first.items.length);
	});

	it('leaves out skipped films without reporting them as unmatched', async () => {
		const { data, matches } = await load();
		const plan = planImport(
			data,
			matches,
			undefined,
			new Set([filmKey({ name: 'Zzyzx Unmatchable Film', year: 1888 })])
		);
		expect(plan.unmatched).toEqual([]);
	});
});

describe('records', () => {
	it('builds a review dated at noon UTC on the watched day', () => {
		const record = buildImportReview(
			{
				kind: 'review',
				tmdbId: 666277,
				title: 'Past Lives',
				posterUrl: 'https://image.tmdb.org/t/p/w500/x.jpg',
				date: '2024-01-02',
				rating: 9,
				isRevisit: true,
				text: 'Great',
				tags: ['cinema']
			},
			metadata
		);
		expect(record).toMatchObject({
			$type: 'social.popfeed.feed.review',
			identifiers: { tmdbId: '666277', imdbId: 'tt13238346' },
			creativeWorkType: 'movie',
			title: 'Past Lives',
			rating: 9,
			createdAt: '2024-01-02T12:00:00.000Z',
			isRevisit: true,
			text: 'Great',
			tags: ['cinema'],
			posterUrl: 'https://image.tmdb.org/t/p/w500/x.jpg',
			genres: ['Drama']
		});
	});

	it('builds watched and watchlist items for their list', () => {
		const list = {
			uri: 'at://did:plc:a/social.popfeed.feed.list/3l' as const,
			listType: 'watched'
		};
		const item = { tmdbId: 129, title: 'Spirited Away', date: '2022-12-30' };
		expect(buildImportListItem({ kind: 'watched', ...item }, list, metadata)).toMatchObject({
			listUri: list.uri,
			listType: 'watched',
			addedAt: '2022-12-30T12:00:00.000Z',
			completedAt: '2022-12-30T12:00:00.000Z',
			status: '#finished',
			identifiers: { tmdbId: '129' }
		});
		const watchlist = buildImportListItem(
			{ kind: 'watchlist', ...item },
			{ ...list, listType: 'movie_watchlist' },
			metadata
		);
		expect(watchlist).not.toHaveProperty('completedAt');
		expect(watchlist.listType).toBe('movie_watchlist');
	});

	it('derives stable, valid record keys per item', () => {
		const item = { kind: 'review', tmdbId: 603, date: '2024-02-10' };
		const rkey = importRkey(item);
		expect(rkey).toMatch(/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/);
		expect(importRkey(item)).toBe(rkey);
		expect(importRkey({ ...item, date: '2024-05-12' })).not.toBe(rkey);
		expect(importRkey({ ...item, kind: 'watched' })).not.toBe(rkey);
		expect(watchedAt('2024-02-10')).toBe('2024-02-10T12:00:00.000Z');
	});
});
