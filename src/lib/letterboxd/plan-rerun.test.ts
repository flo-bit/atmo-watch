import { describe, expect, it } from 'vitest';
import { filmKey, type LetterboxdExport } from './export';
import { importRkey, itemFingerprint, reviewFingerprint } from './keys';
import {
	planImport,
	type ExistingState,
	type FilmMatch,
	type ImportedRecord,
	type ImportItem
} from './plan';
import { buildImportListEntry, buildImportListItem, buildImportReview } from './records';

const did = 'did:plc:a';
const meta = { title: 'x', backdrop: null, genres: [] };
const watchedList = { uri: `at://${did}/social.popfeed.feed.list/3kw` as const };

function exportOf(parts: Partial<LetterboxdExport>): LetterboxdExport {
	return {
		logs: [],
		ratings: [],
		watched: [],
		watchlist: [],
		liked: [],
		favorites: [],
		unresolvedFavorites: [],
		lists: [],
		...parts
	};
}

const log = (name: string, year: number, watchedDate: string, rating: number | null) => ({
	name,
	year,
	uri: `https://boxd.it/${year}`,
	watchedDate,
	rating,
	rewatch: false,
	tags: [],
	review: ''
});

/** A record as the import writes it, as `existingStateFrom` sees it. */
function recordOf(item: ImportItem, edit: Record<string, unknown> = {}): ImportedRecord | null {
	const base = {
		verified: true,
		source: item.source,
		tmdbId: '',
		creativeWorkType: 'movie',
		title: '',
		date: ''
	};
	if (item.kind === 'review') {
		const value = { ...buildImportReview(item, meta), ...edit } as Record<string, unknown>;
		const rkey = importRkey(item);
		return {
			...base,
			rkey,
			uri: `at://${did}/social.popfeed.feed.review/${rkey}`,
			slot: 'review',
			tmdbId: String(item.tmdbId),
			creativeWorkType: item.creativeWorkType ?? 'movie',
			title: item.title,
			date: item.date,
			rating: value.rating as number,
			fingerprint: reviewFingerprint(value)
		};
	}
	if (item.kind === 'watched' || item.kind === 'watchlist' || item.kind === 'liked') {
		const value = { ...buildImportListItem(item, watchedList, meta), ...edit };
		const rkey = importRkey(item);
		return {
			...base,
			rkey,
			uri: `at://${did}/social.popfeed.feed.listItem/${rkey}`,
			slot: item.kind,
			tmdbId: String(item.tmdbId),
			creativeWorkType: item.creativeWorkType ?? 'movie',
			title: item.title,
			date: item.date,
			fingerprint: itemFingerprint(value)
		};
	}
	return null;
}

/** The state after an earlier import wrote `items` (nothing else is there). */
function afterImport(items: ImportItem[], edits: Record<string, Record<string, unknown>> = {}) {
	const records: ImportedRecord[] = [];
	const state: ExistingState = { reviews: [], watched: [], watchlist: [], liked: [], lists: [] };
	for (const item of items) {
		const record = 'title' in item ? recordOf(item, edits[item.title]) : null;
		if (!record) continue;
		records.push(record);
		const id = record.creativeWorkType === 'tv_show' ? `tv_show:${record.tmdbId}` : record.tmdbId;
		if (record.slot === 'review') state.reviews.push(`${id}|${record.date}`);
		else state[record.slot as 'watched' | 'watchlist' | 'liked']!.push(id);
	}
	const keys = records.map((record) => record.rkey);
	return { ...state, imported: keys, rkeys: keys, importedRecords: records } as ExistingState;
}

describe('current ratings', () => {
	const data = exportOf({
		logs: [log('45 Years', 2015, '2018-01-01', 3), log('45 Years', 2015, '2018-03-28', 4)],
		ratings: [{ name: '45 Years', year: 2015, date: '2018-03-28', rating: 3.5 }]
	});
	const matches: Record<string, FilmMatch> = {
		[filmKey({ name: '45 Years', year: 2015 })]: { tmdbId: 1, title: '45 Years' }
	};
	/** What the import wrote before it used ratings.csv. */
	const earlier = () =>
		planImport(data, matches).items.map((item) =>
			item.kind === 'review' && item.date === '2018-03-28' ? { ...item, rating: 8 } : item
		);

	it('gives the latest diary entry the rating from ratings.csv', () => {
		const plan = planImport(data, matches);
		const reviews = plan.items.filter((item) => item.kind === 'review');
		expect(reviews.map((item) => [item.date, item.rating])).toEqual([
			['2018-01-01', 6],
			['2018-03-28', 7]
		]);
	});

	it('uses the first of two diary rows on the same day for the current rating', () => {
		const twice = exportOf({
			logs: [log('45 Years', 2015, '2018-03-28', 4), log('45 Years', 2015, '2018-03-28', 2)],
			ratings: [{ name: '45 Years', year: 2015, date: '2018-03-28', rating: 3.5 }]
		});
		const plan = planImport(twice, matches);
		expect(plan.items.filter((item) => item.kind === 'review')).toEqual([
			expect.objectContaining({ rating: 7 })
		]);
	});

	it('keeps only one write per fallback source across watched and rated diary rows', () => {
		const entry = { ...log('45 Years', 2015, '2018-03-28', 4), uri: '' };
		const plan = planImport(exportOf({ logs: [entry, { ...entry, rating: null }] }), matches);
		expect(plan.items.map((item) => item.kind)).toEqual(['review']);
		expect(plan.counts).toMatchObject({ diary: 1, watched: 0, changed: 1 });
		expect(plan.leftOut).toEqual(['45 Years']);
	});

	it('updates the rating an earlier import wrote, once', () => {
		const plan = planImport(data, matches, afterImport(earlier()));
		expect(plan.items).toEqual([
			expect.objectContaining({
				kind: 'rating',
				tmdbId: 1,
				date: '2018-03-28',
				rating: 7,
				from: 8,
				rkey: importRkey({ kind: 'review', tmdbId: 1, date: '2018-03-28' })
			})
		]);
		expect(plan.counts).toMatchObject({ updated: 1, changed: 0 });
		expect(planImport(data, matches, afterImport(planImport(data, matches).items)).items).toEqual(
			[]
		);
	});

	it('leaves a review the person changed since, and says so', () => {
		for (const edit of [
			{ rating: 5 },
			{ text: 'mine' },
			{ tags: ['x'] },
			{ containsSpoilers: true }
		]) {
			const plan = planImport(data, matches, afterImport(earlier(), { '45 Years': edit }));
			expect(plan.items).toEqual([]);
			expect(plan.counts.changed).toBeGreaterThan(0);
		}
		// Their own review that day (not in the import's keys): untouched, not counted.
		const own: ExistingState = {
			reviews: ['1|2018-01-01', '1|2018-03-28'],
			watched: [],
			watchlist: []
		};
		const plan = planImport(data, matches, own);
		expect(plan.items).toEqual([]);
		expect(plan.counts.changed).toBe(0);
	});

	it('turns an unrated latest diary entry with a current rating into a review', () => {
		const unrated = exportOf({
			logs: [log('Phoenix', 2014, '2018-07-05', null)],
			ratings: [{ name: 'Phoenix', year: 2014, date: '2018-07-05', rating: 4 }]
		});
		const phoenix = { [filmKey({ name: 'Phoenix', year: 2014 })]: { tmdbId: 9, title: 'Phoenix' } };
		const marker: ImportItem = {
			source: 'review:2018-07-05:2014',
			kind: 'watched',
			tmdbId: 9,
			title: 'Phoenix',
			date: '2018-07-05'
		};
		const plan = planImport(unrated, phoenix, afterImport([marker]));
		expect(plan.items).toEqual([
			expect.objectContaining({
				kind: 'review',
				rating: 8,
				replaces: expect.objectContaining({ collection: 'listItem', rkey: importRkey(marker) })
			})
		]);
		// Changed by hand: keep the watched entry without adding a review.
		const edited = planImport(
			unrated,
			phoenix,
			afterImport([marker], { Phoenix: { completedAt: '2018-07-06T12:00:00.000Z' } })
		);
		expect(edited.items).toEqual([]);
		expect(edited.counts.changed).toBe(1);
	});
});

describe('correcting earlier matches', () => {
	const gambit = { name: "The Queen's Gambit", year: 2020 };
	const jazz = { name: 'Jazz', year: 2001, uri: 'https://boxd.it/jazz' };
	const pickpocket = { name: 'Pickpocket', year: 1997 };
	const yiYi = { name: 'Yi Yi', year: 2000 };
	const data = exportOf({
		logs: [{ ...log(gambit.name, gambit.year, '2020-11-11', 4.5), review: 'Great' }],
		watchlist: [{ ...jazz, date: '2020-06-11' }],
		lists: [
			{
				name: 'Niche',
				description: '',
				tags: [],
				date: '2020-06-08',
				films: [
					{ ...yiYi, position: 1, note: '', uri: '' },
					{ ...pickpocket, position: 2, note: 'a note', uri: 'https://boxd.it/pickpocket' }
				]
			}
		]
	});
	const wrong: Record<string, FilmMatch> = {
		[filmKey(gambit)]: { tmdbId: 784047, title: "Creating The Queen's Gambit" },
		[filmKey(jazz)]: { tmdbId: 16858, title: 'All That Jazz', doubtful: true },
		[filmKey(yiYi)]: { tmdbId: 25538, title: 'Yi Yi' },
		[filmKey(pickpocket)]: { tmdbId: 690, title: 'Pickpocket' }
	};
	/** Today's matches, with what TMDB returned for each title. */
	const right: Record<string, FilmMatch> = {
		[filmKey(gambit)]: {
			tmdbId: 87739,
			title: "The Queen's Gambit",
			creativeWorkType: 'tv_show',
			seen: ['784047', 'tv_show:87739']
		},
		[filmKey(jazz)]: {
			tmdbId: 20861,
			title: 'Jazz',
			creativeWorkType: 'tv_show',
			seen: ['16858', '352467', 'tv_show:20861']
		},
		[filmKey(yiYi)]: { tmdbId: 25538, title: 'Yi Yi', seen: ['25538'] },
		[filmKey(pickpocket)]: { tmdbId: 52103, title: 'Pickpocket', seen: ['52103', '690'] }
	};

	/** The state after the first import with the wrong matches. */
	function firstRun(edits: Record<string, Record<string, unknown>> = {}) {
		const first = planImport(data, wrong, undefined, undefined, '2026-12-01');
		const state = afterImport(first.items, edits);
		const listItem = first.items.find((item) => item.kind === 'list')!;
		const listRef = (listItem as { list: { name: string; date: string } }).list;
		const listUri = `at://${did}/social.popfeed.feed.list/${importRkey({ kind: 'list', list: listRef })}`;
		const itemUri = (tmdbId: number) =>
			`at://${did}/social.popfeed.feed.listItem/${importRkey({ kind: 'listItem', list: listRef, tmdbId })}`;
		for (const entry of first.items) {
			if (entry.kind !== 'listItem') continue;
			const value = { ...buildImportListEntry(entry, did, meta), ...edits[entry.title] };
			const rkey = itemUri(entry.tmdbId).split('/').pop()!;
			state.imported!.push(rkey);
			state.rkeys!.push(rkey);
			state.importedRecords!.push({
				verified: true,
				source: entry.source,
				rkey,
				uri: itemUri(entry.tmdbId),
				slot: `list:${listUri}`,
				tmdbId: String(entry.tmdbId),
				creativeWorkType: 'movie',
				title: entry.title,
				date: entry.date,
				fingerprint: itemFingerprint(value)
			});
		}
		state.imported!.push(listUri.split('/').pop()!);
		state.lists = [
			{
				uri: listUri,
				name: 'Niche',
				itemOrder: [itemUri(25538), itemUri(690)],
				items: { '25538': itemUri(25538), '690': itemUri(690) }
			}
		];
		return { state, listUri, itemUri };
	}

	it('does not replace a different source with overlapping search results', () => {
		const { state } = firstRun();
		const movie = state.importedRecords!.find((item) => item.tmdbId === '690')!;
		movie.source = 'list:different-remake';
		const plan = planImport(data, right, state);
		expect(plan.items.find((item) => item.kind === 'listItem')).toBeUndefined();
	});

	it('flags an uncertain entry for review even if the same key is now present', () => {
		const input = exportOf({ watchlist: data.watchlist });
		const state = afterImport(planImport(input, right).items);
		state.pending = state.rkeys;
		state.imported = [];
		const plan = planImport(input, right, state);
		expect(plan.leftOut).toEqual(['Jazz']);
		expect(plan.items).toEqual([]);
		expect(plan.known).toEqual([]);
	});

	it('keeps possible legacy removals out of an automatic rematch', () => {
		const input = exportOf({ watchlist: data.watchlist });
		const state: ExistingState = {
			reviews: [],
			watched: [],
			watchlist: [],
			imported: [importRkey({ kind: 'watchlist', date: '2020-06-11', tmdbId: 16858 })],
			rkeys: []
		};
		const plan = planImport(input, right, state);
		expect(plan.items).toEqual([]);
		expect(plan.counts.changed).toBe(1);
	});

	it('preserves removals across rematches and a new Favorites date', () => {
		const input = exportOf({ watchlist: data.watchlist, favorites: [jazz] });
		const first = planImport(input, wrong, undefined, undefined, '2026-12-01');
		const state: ExistingState = {
			reviews: [],
			watched: [],
			watchlist: [],
			imported: first.items.map((item) => (item.kind === 'rating' ? item.rkey : importRkey(item))),
			rkeys: [],
			removedSources: first.items.flatMap((item) => (item.source ? [item.source] : []))
		};
		expect(planImport(input, right, state, undefined, '2026-12-03').items).toEqual([]);
	});

	it('replaces the record the same export entry got with another film', () => {
		const { state, listUri, itemUri } = firstRun();
		const plan = planImport(data, right, state, undefined, '2026-12-09');
		expect(plan.items.find((item) => item.kind === 'review')).toMatchObject({
			tmdbId: 87739,
			creativeWorkType: 'tv_show',
			rating: 9,
			text: 'Great',
			replaces: {
				collection: 'review',
				rkey: importRkey({ kind: 'review', tmdbId: 784047, date: '2020-11-11' }),
				tmdbId: 784047,
				creativeWorkType: 'movie'
			}
		});
		expect(plan.items.find((item) => item.kind === 'watchlist')).toMatchObject({
			tmdbId: 20861,
			replaces: { rkey: importRkey({ kind: 'watchlist', tmdbId: 16858, date: '2020-06-11' }) }
		});
		expect(plan.items.find((item) => item.kind === 'listItem')).toMatchObject({
			tmdbId: 52103,
			note: 'a note',
			replaces: { tmdbId: 690 }
		});
		expect(plan.items.find((item) => item.kind === 'list')).toMatchObject({
			list: { uri: listUri },
			itemOrder: [itemUri(25538), 52103],
			replaced: [{ uri: itemUri(690), entry: 52103 }]
		});
		expect(plan.counts).toMatchObject({ corrected: 3, diary: 0, watchlist: 0, changed: 0 });
		expect(plan.previews.diary).toEqual([]);
		expect(plan.lists).toEqual([]);
	});

	it('does not classify progress, facets and unknown revisions as safe replacements', () => {
		const { state } = firstRun({
			"Creating The Queen's Gambit": { facets: [{}] },
			'All That Jazz': { startedAt: '2021-01-01', status: '#in_progress' },
			Pickpocket: { extension: true }
		});
		for (const record of state.importedRecords!) record.verified = false;
		const plan = planImport(data, right, state);
		expect(plan.counts).toMatchObject({ corrected: 0, changed: 3 });
		expect(plan.items).toEqual([]);
		expect(plan.leftOut).toEqual(["The Queen's Gambit", 'Jazz', 'Pickpocket']);
		expect(plan.counts).toMatchObject({ diary: 0, reviews: 0, watchlist: 0 });
		expect(plan.lists).toEqual([]);
		expect(plan.previews.diary).toEqual([]);
	});

	it('omits a legacy rematch from a mixed list and its new order', () => {
		const { state, itemUri } = firstRun();
		for (const record of state.importedRecords!) {
			record.verified = false;
			delete record.source;
		}
		const extra = { ...jazz, position: 3, note: '' };
		const list = data.lists[0];
		const input = exportOf({ lists: [{ ...list, films: [...list.films, extra] }] });
		const plan = planImport(input, right, state);
		expect(plan.items.map((item) => item.kind)).toEqual(['listItem', 'list']);
		expect(plan.items[1]).toMatchObject({ itemOrder: [itemUri(25538), 'tv_show:20861'] });
		expect(plan.lists[0].added).toBe(1);
		expect(plan.leftOut).toEqual(['Pickpocket']);
	});

	it('leaves records the person changed since', () => {
		const { state } = firstRun({
			"Creating The Queen's Gambit": { text: 'My own words' },
			Pickpocket: { description: 'mine' }
		});
		const plan = planImport(data, right, state, undefined, '2026-12-09');
		expect(plan.items.map((item) => item.kind)).toEqual(['watchlist']);
		expect(plan.counts).toMatchObject({ corrected: 1, changed: 2 });
	});

	it('never replaces with a guess, a film without search results, or records it did not write', () => {
		const { state } = firstRun();
		const guess = {
			...right,
			[filmKey(jazz)]: { ...right[filmKey(jazz)], doubtful: true as const }
		};
		expect(
			planImport(data, guess, state).items.find((item) => item.kind === 'watchlist')
		).toBeUndefined();
		const picked = {
			...right,
			[filmKey(jazz)]: { tmdbId: 20861, title: 'Jazz', manual: true as const }
		};
		expect(
			planImport(data, picked, state).items.find((item) => item.kind === 'watchlist')
		).toBeUndefined();
		expect(planImport(data, picked, state).leftOut).toContain('Jazz');
		const theirs = { ...state, imported: [], importedRecords: [] };
		expect(planImport(data, right, theirs).counts.corrected).toBe(0);
	});

	it('never deletes records of films that left the export, were skipped or not found now', () => {
		const { state } = firstRun();
		// Another film was in the watchlist that day and is gone now; Jazz has a new match.
		const gone = planImport(
			exportOf({ ...data, watchlist: [{ ...jazz, date: '2020-06-11' }] }),
			{ ...right, [filmKey(jazz)]: { ...right[filmKey(jazz)], seen: ['tv_show:20861', '999'] } },
			state
		);
		expect(gone.items.some((item) => 'replaces' in item && item.replaces?.tmdbId === 16858)).toBe(
			false
		);
		// Skipped, or no match this time: nothing is replaced or deleted.
		for (const plan of [
			planImport(data, right, state, new Set([filmKey(gambit)])),
			planImport(data, { ...right, [filmKey(gambit)]: null as unknown as FilmMatch }, state)
		]) {
			expect(plan.items.some((item) => item.kind === 'review')).toBe(false);
		}
		// Another film watchlisted the same day that wasn't matched now: unclear, leave it.
		const crowded = exportOf({
			...data,
			watchlist: [
				{ ...jazz, date: '2020-06-11' },
				{ name: 'Unknown', year: 2001, date: '2020-06-11' }
			]
		});
		expect(
			planImport(crowded, right, state).items.find((item) => item.kind === 'watchlist')
		).toBeUndefined();
	});

	it('does not take a renamed imported list for another list with its new name', () => {
		const { state, listUri } = firstRun();
		state.lists![0].name = 'Other';
		const two = exportOf({
			...data,
			lists: [
				...data.lists,
				{
					name: 'Other',
					description: '',
					tags: [],
					date: '2021-01-01',
					films: [{ ...yiYi, position: 1, note: '', uri: '' }]
				}
			]
		});
		const plan = planImport(two, right, state, undefined, '2026-12-09');
		const other = plan.items.find((item) => item.kind === 'list' && item.list.name === 'Other');
		expect(other).toMatchObject({ list: { name: 'Other' } });
		expect((other as { list: { uri?: string } }).list.uri).not.toBe(listUri);
	});
});
