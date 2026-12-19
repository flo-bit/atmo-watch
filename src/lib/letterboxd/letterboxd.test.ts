import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseCsv } from './csv';
import { filmKey, LetterboxdExportError, readLetterboxdExport } from './export';
import {
	exportFilms,
	MAX_LIST_ITEMS,
	planImport,
	type ExistingState,
	type FilmMatch,
	type ImportListItem
} from './plan';
import { truncateBytes } from './text';
import {
	buildImportList,
	buildImportListEntry,
	buildImportListItem,
	buildImportReview,
	importListItemUri,
	importRkey,
	watchedAt
} from './records';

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
	'Dune: Part Two|2024': 693134,
	'Hancock|2008': 8960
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
		expect(data.liked.map((film) => film.name)).toEqual(['Past Lives', 'Spirited Away']);
		// deleted/ copies are ignored
		expect(data.logs.some((log) => log.name === 'Deleted Film')).toBe(false);
	});

	it('resolves favourite films by their URI elsewhere in the export', async () => {
		const { data } = await load();
		expect(data.favorites).toMatchObject([
			{ name: 'Past Lives', year: 2023 },
			{ name: 'Dune: Part Two', year: 2024 },
			{ name: 'Hancock', year: 2008 } // only in a list
		]);
		expect(data.unresolvedFavorites).toEqual(['https://boxd.it/zzzz']);
	});

	it('reads lists in position order with notes', async () => {
		const { data } = await load();
		expect(data.lists).toHaveLength(1);
		const [list] = data.lists;
		expect(list).toMatchObject({
			name: 'Comfort films',
			description: 'For a slow Sunday.',
			tags: ['cozy', 'rainy day'],
			date: '2024-07-01'
		});
		expect(list.films.map((film) => [film.position, film.name, film.note])).toEqual([
			[1, 'Paddington 2', 'Every time, "Aunt Lucy" gets me.'],
			[2, 'Spirited Away', ''],
			[3, 'Hancock', ''],
			[4, 'Zzyzx Unmatchable Film', '']
		]);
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
		expect(plan.counts).toEqual({
			diary: 5, // 6 matched diary rows minus Aftersun (unrated, no text)
			ratings: 1, // Paddington 2 has a rating but no diary row
			reviews: 2,
			watched: 2, // Aftersun (diary, unrated) and Spirited Away (watched only)
			watchlist: 2,
			liked: 2,
			existing: 0,
			removed: 0,
			corrected: 0,
			updated: 0,
			changed: 0
		});
		expect(plan.favorites).toEqual({ added: 3, skipped: false });
		expect(plan.unresolvedFavorites).toEqual(['https://boxd.it/zzzz']);
		expect(plan.lists).toMatchObject([
			{ name: 'Comfort films', added: 3, total: 4, existing: false, capped: 0 }
		]);
		expect(plan.lists[0].films.map((film) => film.tmdbId)).toEqual([346648, 129, 8960]);
		expect(plan.previews.diary.map((film) => film.tmdbId)).toEqual([666277, 603, 146, 976893]);

		const reviews = plan.items.filter((item) => item.kind === 'review');
		expect(reviews.map((item) => [item.tmdbId, item.date, item.rating])).toEqual([
			[666277, '2024-01-02', 9],
			[603, '2024-02-10', 10],
			[146, '2024-03-09', 7],
			[976893, '2024-04-01', 0], // written review without a rating
			[603, '2024-05-12', 8],
			[346648, '2023-08-21', 10]
		]);
		expect(
			plan.items.find((item) => item.kind === 'watched' && item.tmdbId === 965150)
		).toMatchObject({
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
			),
			liked: first.items.flatMap((item) => (item.kind === 'liked' ? [String(item.tmdbId)] : [])),
			lists: first.items.flatMap((item) => {
				if (item.kind !== 'list') return [];
				const entries = first.items.filter(
					(entry) => entry.kind === 'listItem' && entry.list === item.list
				);
				return [
					{
						uri: `at://did:plc:a/social.popfeed.feed.list/${item.list.name}`,
						name: item.list.name,
						...(item.list.listType ? { listType: item.list.listType } : {}),
						items: Object.fromEntries(
							entries.map((entry) => [
								String((entry as { tmdbId: number }).tmdbId),
								`at://item/${(entry as { tmdbId: number }).tmdbId}`
							])
						)
					}
				];
			})
		};
		const second = planImport(data, matches, existing);
		expect(second.items).toEqual([]);
		expect(second.lists).toEqual([]);
		expect(second.favorites).toEqual({ added: 0, skipped: false });
		expect(second.counts.existing).toBe(first.items.filter((item) => item.kind !== 'list').length);
	});

	it('creates new lists ordered by position with notes', async () => {
		const { data, matches } = await load();
		const plan = planImport(data, matches, undefined, undefined, '2026-12-07');
		const list = plan.items.find(
			(item) => item.kind === 'list' && item.list.name === 'Comfort films'
		);
		expect(list).toEqual({
			kind: 'list',
			list: { name: 'Comfort films', date: '2024-07-01' },
			description: 'For a slow Sunday.',
			tags: ['cozy', 'rainy day'],
			itemOrder: [346648, 129, 8960]
		});
		const favorites = plan.items.find(
			(item) => item.kind === 'list' && item.list.listType === 'favorites'
		);
		expect(favorites).toMatchObject({
			list: { name: 'Favorites', listType: 'favorites', date: '2026-12-07' },
			itemOrder: [666277, 693134, 8960]
		});
		const paddington = plan.items.find(
			(item) => item.kind === 'listItem' && item.tmdbId === 346648
		);
		expect(paddington).toMatchObject({ note: 'Every time, "Aunt Lucy" gets me.' });
	});

	it('adds only missing films to a list with the same name', async () => {
		const { data, matches } = await load();
		const uri = 'at://did:plc:a/social.popfeed.feed.list/comfort';
		const existing: ExistingState = {
			reviews: [],
			watched: [],
			watchlist: [],
			lists: [
				{
					uri,
					name: 'Comfort films',
					itemOrder: ['at://item/129'],
					items: { '129': 'at://item/129' }
				},
				// Same name but a type: not the imported list.
				{ uri: 'at://x/fav', name: 'Comfort films', listType: 'favorites', items: {} }
			]
		};
		const plan = planImport(data, matches, existing);
		const entries = plan.items.filter((item) => item.kind === 'listItem' && item.list.uri === uri);
		expect(entries.map((entry) => (entry as { tmdbId: number }).tmdbId)).toEqual([346648, 8960]);
		expect(plan.items.find((item) => item.kind === 'list' && item.list.uri === uri)).toMatchObject({
			// Letterboxd's order; the import adds the new films to the list's own order.
			itemOrder: [346648, 'at://item/129', 8960]
		});
		expect(plan.lists).toMatchObject([
			{ name: 'Comfort films', added: 2, total: 4, existing: true }
		]);
		// The order step comes after the films, so it sees which of them were saved.
		const kinds = plan.items.flatMap((item) =>
			'list' in item && item.list.uri === uri ? [item.kind] : []
		);
		expect(kinds).toEqual(['listItem', 'listItem', 'list']);
	});

	it('keeps existing favourites and says so', async () => {
		const { data, matches } = await load();
		const plan = planImport(data, matches, {
			reviews: [],
			watched: [],
			watchlist: [],
			lists: [{ uri: 'at://x/fav', name: 'Favs', listType: 'favorites', items: { '1': 'at://i' } }]
		});
		expect(plan.favorites).toEqual({ added: 0, skipped: true });
		expect(plan.items.some((item) => 'list' in item && item.list.listType === 'favorites')).toBe(
			false
		);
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

describe('re-runs and lists', () => {
	const none: ExistingState = { reviews: [], watched: [], watchlist: [] };

	/** What a first import wrote, as record keys, and the state after it. */
	async function firstRun() {
		const { data, matches } = await load();
		const first = planImport(data, matches, none, undefined, '2026-12-07');
		const keys = first.items.map((item) =>
			item.kind === 'list'
				? importRkey({ kind: 'list', list: item.list })
				: item.kind === 'listItem'
					? importRkey({ kind: 'listItem', list: item.list, tmdbId: item.tmdbId })
					: importRkey(item)
		);
		return { data, matches, first, keys };
	}

	it('does not add back films removed by hand after an import', async () => {
		const { data, matches, first, keys } = await firstRun();
		const liked = first.items.find((item) => item.kind === 'liked') as ImportListItem;
		const watchlist = first.items.find((item) => item.kind === 'watchlist') as ImportListItem;
		const removed = new Set([importRkey(liked), importRkey(watchlist)]);
		// Everything else is still there.
		const rest = first.items.filter((item) => item !== liked && item !== watchlist);
		const existing: ExistingState = {
			reviews: rest.flatMap((item) =>
				item.kind === 'review' ? [`${item.tmdbId}|${item.date}`] : []
			),
			watched: rest.flatMap((item) => (item.kind === 'watched' ? [String(item.tmdbId)] : [])),
			watchlist: rest.flatMap((item) => (item.kind === 'watchlist' ? [String(item.tmdbId)] : [])),
			liked: rest.flatMap((item) => (item.kind === 'liked' ? [String(item.tmdbId)] : [])),
			imported: keys,
			rkeys: keys.filter((key) => !removed.has(key)),
			lists: []
		};
		const second = planImport(data, matches, existing, undefined, '2026-12-07');
		expect(second.items.some((item) => item.kind === 'liked' && item.tmdbId === liked.tmdbId)).toBe(
			false
		);
		expect(
			second.items.some((item) => item.kind === 'watchlist' && item.tmdbId === watchlist.tmdbId)
		).toBe(false);
		expect(second.counts.removed).toBeGreaterThanOrEqual(2);
	});

	it('does not add back films removed from an imported list, or the list itself', async () => {
		const { data, matches, first, keys } = await firstRun();
		const comfort = first.items.find(
			(item) => item.kind === 'list' && item.list.name === 'Comfort films'
		)!;
		const listRef = (comfort as { list: { name: string; date: string } }).list;
		const uri = `at://did:plc:a/social.popfeed.feed.list/${importRkey({ kind: 'list', list: listRef })}`;
		const itemUri = (tmdbId: number) =>
			`at://did:plc:a/social.popfeed.feed.listItem/${importRkey({ kind: 'listItem', list: listRef, tmdbId })}`;
		// Paddington 2 (346648) was taken out of the list; the list was renamed.
		const existing: ExistingState = {
			...none,
			imported: keys,
			rkeys: keys.filter(
				(key) => key !== importRkey({ kind: 'listItem', list: listRef, tmdbId: 346648 })
			),
			lists: [
				{
					uri,
					name: 'Cozy',
					itemOrder: [itemUri(129), itemUri(8960)],
					items: { '129': itemUri(129), '8960': itemUri(8960) }
				}
			]
		};
		const second = planImport(data, matches, existing, undefined, '2026-12-07');
		expect(second.items.filter((item) => 'list' in item && item.list.uri === uri)).toEqual([]);
		expect(
			second.items.some((item) => item.kind === 'list' && item.list.name === 'Comfort films')
		).toBe(false);

		// The whole list deleted: not made again.
		const gone = planImport(
			data,
			matches,
			{ ...none, imported: keys, rkeys: [], lists: [] },
			undefined,
			'2026-12-07'
		);
		expect(gone.items.some((item) => 'list' in item && item.list.name === 'Comfort films')).toBe(
			false
		);
		expect(gone.items).toEqual([]);
	});

	it('adds films that are new in the export after an earlier import', async () => {
		const { data, matches, keys } = await firstRun();
		data.liked.push({ name: 'Seven Samurai', year: 1954, date: '2025-01-01' });
		const second = planImport(
			data,
			matches,
			{ ...none, imported: keys, rkeys: keys, lists: [] },
			undefined,
			'2026-12-07'
		);
		expect(second.items).toMatchObject([
			{ kind: 'liked', tmdbId: 346, title: 'Seven Samurai', date: '2025-01-01' }
		]);
	});

	it('remembers what an earlier import wrote before imports were remembered', async () => {
		const { data, matches, keys } = await firstRun();
		const plan = planImport(
			data,
			matches,
			{
				reviews: ['603|2024-02-10'],
				watched: [],
				watchlist: [],
				rkeys: keys,
				imported: ['something-else']
			},
			undefined,
			'2026-12-07'
		);
		expect(plan.known).toEqual([importRkey({ kind: 'review', tmdbId: 603, date: '2024-02-10' })]);
	});

	it('matches lists by name ignoring case and spaces, including popfeed default lists', async () => {
		const { data, matches } = await load();
		for (const candidate of [
			{ uri: 'at://x/a', name: '  comfort FILMS ', items: {} },
			{ uri: 'at://x/b', name: 'Comfort films', listType: 'default', items: {} }
		]) {
			const plan = planImport(data, matches, { ...none, lists: [candidate] });
			expect(plan.lists[0]).toMatchObject({ existing: true });
			expect(
				plan.items.filter((item) => item.kind === 'listItem' && item.list.uri === candidate.uri)
			).toHaveLength(3);
		}
	});

	it('never adds films to a list of books with the same name', async () => {
		const { data, matches } = await load();
		const plan = planImport(data, matches, {
			...none,
			lists: [{ uri: 'at://x/books', name: 'Comfort films', otherMedia: true, items: {} }]
		});
		expect(plan.lists[0]).toMatchObject({ existing: false });
		expect(plan.items.some((item) => 'list' in item && item.list.uri === 'at://x/books')).toBe(
			false
		);
	});

	it('caps a list at the most films a list can hold', async () => {
		const { data } = await load();
		const films = Array.from({ length: MAX_LIST_ITEMS + 5 }, (_, index) => ({
			name: `Film ${index}`,
			year: 2000,
			position: index + 1,
			note: '',
			uri: ''
		}));
		data.lists = [{ name: 'Everything', description: '', tags: [], date: '2024-01-01', films }];
		const matches = Object.fromEntries(
			films.map((film, index) => [filmKey(film), { tmdbId: index + 1, title: film.name }])
		);
		const plan = planImport(data, matches);
		expect(plan.lists[0]).toMatchObject({
			added: MAX_LIST_ITEMS,
			total: MAX_LIST_ITEMS,
			capped: 5
		});
		const list = plan.items.find((item) => item.kind === 'list');
		expect(list && 'itemOrder' in list && list.itemOrder.length).toBe(MAX_LIST_ITEMS);
	});

	it('truncates names and descriptions by bytes', async () => {
		const { data, matches } = await load();
		data.lists[0].name = '🎬'.repeat(40); // 160 bytes
		data.lists[0].description = 'é'.repeat(400); // 800 bytes
		const plan = planImport(data, matches);
		const list = plan.items.find((item) => item.kind === 'list' && !item.list.listType)!;
		const encoder = new TextEncoder();
		const record = buildImportList(list as Parameters<typeof buildImportList>[0], 'did:plc:a');
		expect(encoder.encode(record.name).length).toBeLessThanOrEqual(100);
		expect(record.name).toBe('🎬'.repeat(25));
		expect(encoder.encode(record.description ?? '').length).toBeLessThanOrEqual(500);
		expect(truncateBytes('a👍🏽b', 5)).toBe('a');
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

	it('builds lists and their items with deterministic URIs', () => {
		const did = 'did:plc:a';
		const list = { name: 'Comfort films', date: '2024-07-01' };
		const record = buildImportList(
			{ kind: 'list', list, description: 'Slow', tags: ['cozy'], itemOrder: [129, 'at://kept'] },
			did
		);
		expect(record).toEqual({
			$type: 'social.popfeed.feed.list',
			name: 'Comfort films',
			description: 'Slow',
			createdAt: '2024-07-01T12:00:00.000Z',
			tags: ['cozy'],
			ordered: true,
			itemOrder: [importListItemUri(did, { list, tmdbId: 129 }), 'at://kept']
		});
		const entry = buildImportListEntry(
			{ kind: 'listItem', list, tmdbId: 129, title: 'Spirited Away', date: list.date, note: 'Hi' },
			did,
			metadata
		);
		expect(entry).toMatchObject({
			listUri: `at://${did}/social.popfeed.feed.list/${importRkey({ kind: 'list', list })}`,
			description: 'Hi',
			addedAt: '2024-07-01T12:00:00.000Z'
		});
		expect(entry).not.toHaveProperty('listType');
		expect(entry).not.toHaveProperty('completedAt');
	});

	it('keys films the same in a new list and in that list found again by a re-run', () => {
		const did = 'did:plc:a';
		const list = { name: 'Comfort films', date: '2024-07-01' };
		const uri = `at://${did}/social.popfeed.feed.list/${importRkey({ kind: 'list', list })}`;
		const found = { ...list, date: '2026-12-08', uri };
		expect(importListItemUri(did, { list: found, tmdbId: 129 })).toBe(
			importListItemUri(did, { list, tmdbId: 129 })
		);
		// A list the person made themselves keys films by its URI.
		const own = { ...list, uri: `at://${did}/social.popfeed.feed.list/3kmine` };
		expect(importListItemUri(did, { list: own, tmdbId: 129 })).not.toBe(
			importListItemUri(did, { list, tmdbId: 129 })
		);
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
