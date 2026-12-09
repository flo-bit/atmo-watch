import { describe, expect, it } from 'vitest';
import { filmKey, type LetterboxdExport } from './export';
import { importRkey } from './keys';
import {
	planImport,
	type ExistingState,
	type FilmMatch,
	type ImportedRecord,
	type ImportItem
} from './plan';

const did = 'did:plc:a';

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
	watchedDate,
	rating,
	rewatch: false,
	tags: [],
	review: ''
});

/** The state after an earlier import wrote `items` (and nothing else is there). */
function afterImport(items: ImportItem[], extra: Partial<ExistingState> = {}): ExistingState {
	const records: ImportedRecord[] = [];
	const state: ExistingState = { reviews: [], watched: [], watchlist: [], liked: [], lists: [] };
	for (const item of items) {
		if (item.kind === 'review') {
			const rkey = importRkey(item);
			const id = item.creativeWorkType ? `tv_show:${item.tmdbId}` : String(item.tmdbId);
			state.reviews.push(`${id}|${item.date}`);
			records.push({
				rkey,
				uri: `at://${did}/social.popfeed.feed.review/${rkey}`,
				slot: 'review',
				tmdbId: String(item.tmdbId),
				creativeWorkType: item.creativeWorkType ?? 'movie',
				title: item.title,
				date: item.date,
				rating: item.rating
			});
		} else if (item.kind === 'watched' || item.kind === 'watchlist' || item.kind === 'liked') {
			const rkey = importRkey(item);
			state[item.kind]!.push(
				item.creativeWorkType ? `tv_show:${item.tmdbId}` : String(item.tmdbId)
			);
			records.push({
				rkey,
				uri: `at://${did}/social.popfeed.feed.listItem/${rkey}`,
				slot: item.kind,
				tmdbId: String(item.tmdbId),
				creativeWorkType: item.creativeWorkType ?? 'movie',
				title: item.title,
				date: item.date
			});
		}
	}
	const keys = records.map((record) => record.rkey);
	return {
		...state,
		imported: keys,
		rkeys: keys,
		importedRecords: records,
		...extra
	};
}

describe('current ratings', () => {
	const data = exportOf({
		logs: [log('45 Years', 2015, '2018-01-01', 3), log('45 Years', 2015, '2018-03-28', 4)],
		ratings: [{ name: '45 Years', year: 2015, date: '2018-03-28', rating: 3.5 }]
	});
	const matches: Record<string, FilmMatch> = {
		[filmKey({ name: '45 Years', year: 2015 })]: { tmdbId: 1, title: '45 Years' }
	};

	it('gives the latest diary entry the rating from ratings.csv', () => {
		const plan = planImport(data, matches);
		const reviews = plan.items.filter((item) => item.kind === 'review');
		expect(reviews.map((item) => [item.date, item.rating])).toEqual([
			['2018-01-01', 6],
			['2018-03-28', 7]
		]);
		expect(plan.counts).toMatchObject({ diary: 2, ratings: 0, updated: 0 });
	});

	it('updates the rating an earlier import wrote, once', () => {
		// What the import wrote before it used ratings.csv.
		const earlier = planImport(data, matches).items.map((item) =>
			item.kind === 'review' && item.date === '2018-03-28' ? { ...item, rating: 8 } : item
		);
		const plan = planImport(data, matches, afterImport(earlier));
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
		expect(plan.counts.updated).toBe(1);

		// Already the current rating: nothing to do.
		expect(planImport(data, matches, afterImport(planImport(data, matches).items)).items).toEqual(
			[]
		);
	});

	it('leaves a rating the person changed since, and reviews they made themselves', () => {
		const earlier = planImport(data, matches).items.map((item) =>
			item.kind === 'review' && item.date === '2018-03-28' ? { ...item, rating: 5 } : item
		);
		expect(planImport(data, matches, afterImport(earlier)).items).toEqual([]);
		// Their own review on that day (not in the import's keys).
		const own: ExistingState = {
			reviews: ['1|2018-01-01', '1|2018-03-28'],
			watched: [],
			watchlist: [],
			imported: [],
			importedRecords: []
		};
		expect(planImport(data, matches, own).items).toEqual([]);
	});

	it('turns an unrated latest diary entry with a current rating into a review', () => {
		const unrated = exportOf({
			logs: [log('Phoenix', 2014, '2018-07-05', null)],
			ratings: [{ name: 'Phoenix', year: 2014, date: '2018-07-05', rating: 4 }]
		});
		const phoenix = { [filmKey({ name: 'Phoenix', year: 2014 })]: { tmdbId: 9, title: 'Phoenix' } };
		expect(planImport(unrated, phoenix).items).toEqual([
			expect.objectContaining({ kind: 'review', rating: 8 })
		]);
		// An earlier import marked it watched: the review takes the marker's place.
		const marker: ImportItem = { kind: 'watched', tmdbId: 9, title: 'Phoenix', date: '2018-07-05' };
		const plan = planImport(unrated, phoenix, afterImport([marker]));
		expect(plan.items).toEqual([
			expect.objectContaining({
				kind: 'review',
				rating: 8,
				replaces: expect.objectContaining({ collection: 'listItem', rkey: importRkey(marker) })
			})
		]);
		expect(plan.counts).toMatchObject({ updated: 1 });
	});
});

describe('shows', () => {
	it('imports a show match as a show, keyed apart from a movie with the same id', () => {
		const data = exportOf({
			watchlist: [{ name: 'Prohibition', year: 2011, date: '2020-06-11' }],
			ratings: [{ name: 'Prohibition', year: 2011, date: '2020-06-12', rating: 4 }]
		});
		const matches = {
			[filmKey({ name: 'Prohibition', year: 2011 })]: {
				tmdbId: 39983,
				title: 'Prohibition',
				creativeWorkType: 'tv_show' as const
			}
		};
		const plan = planImport(data, matches, {
			reviews: ['39983|2020-06-12'],
			watched: [],
			watchlist: ['39983']
		});
		expect(
			plan.items.map((item) => [item.kind, 'creativeWorkType' in item && item.creativeWorkType])
		).toEqual([
			['review', 'tv_show'],
			['watchlist', 'tv_show']
		]);
		const show = { kind: 'watchlist', tmdbId: 39983, date: '2020-06-11' };
		expect(importRkey({ ...show, creativeWorkType: 'tv_show' })).not.toBe(importRkey(show));
		expect(importRkey({ ...show, creativeWorkType: 'movie' })).toBe(importRkey(show));
	});
});

describe('correcting earlier matches', () => {
	const jazz = filmKey({ name: 'Jazz', year: 2001 });
	const data = exportOf({
		logs: [{ ...log("The Queen's Gambit", 2020, '2020-11-11', 4.5), review: 'Great' }],
		watchlist: [{ name: 'Jazz', year: 2001, date: '2020-06-11' }],
		lists: [
			{
				name: 'Niche',
				description: '',
				tags: [],
				date: '2020-06-08',
				films: [
					{ name: 'Yi Yi', year: 2000, position: 1, note: '', uri: '' },
					{ name: 'Pickpocket', year: 1997, position: 2, note: '', uri: '' }
				]
			}
		]
	});
	const wrong: Record<string, FilmMatch> = {
		[filmKey({ name: "The Queen's Gambit", year: 2020 })]: {
			tmdbId: 784047,
			title: "Creating The Queen's Gambit"
		},
		[jazz]: { tmdbId: 16858, title: 'All That Jazz', doubtful: true },
		[filmKey({ name: 'Yi Yi', year: 2000 })]: { tmdbId: 25538, title: 'Yi Yi' },
		[filmKey({ name: 'Pickpocket', year: 1997 })]: { tmdbId: 690, title: 'Pickpocket' }
	};
	const right: Record<string, FilmMatch> = {
		...wrong,
		[filmKey({ name: "The Queen's Gambit", year: 2020 })]: {
			tmdbId: 87739,
			title: "The Queen's Gambit",
			creativeWorkType: 'tv_show'
		},
		[jazz]: { tmdbId: 20861, title: 'Jazz', creativeWorkType: 'tv_show' },
		[filmKey({ name: 'Pickpocket', year: 1997 })]: { tmdbId: 52103, title: 'Pickpocket' }
	};

	/** The state after the first import with the wrong matches. */
	function firstRun() {
		const first = planImport(data, wrong, undefined, undefined, '2026-12-01');
		const state = afterImport(first.items);
		const list = first.items.find((item) => item.kind === 'list')!;
		const listRef = (list as { list: { name: string; date: string } }).list;
		const listUri = `at://${did}/social.popfeed.feed.list/${importRkey({ kind: 'list', list: listRef })}`;
		const itemUri = (tmdbId: number) =>
			`at://${did}/social.popfeed.feed.listItem/${importRkey({ kind: 'listItem', list: listRef, tmdbId })}`;
		for (const [tmdbId, title] of [
			[25538, 'Yi Yi'],
			[690, 'Pickpocket']
		] as const) {
			const rkey = itemUri(tmdbId).split('/').pop()!;
			state.imported!.push(rkey);
			state.rkeys!.push(rkey);
			state.importedRecords!.push({
				rkey,
				uri: itemUri(tmdbId),
				slot: `list:${listUri}`,
				tmdbId: String(tmdbId),
				creativeWorkType: 'movie',
				title,
				date: '2020-06-08'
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

	it('replaces records an earlier import wrote for a film that now matches differently', () => {
		const { state, listUri, itemUri } = firstRun();
		const plan = planImport(data, right, state, undefined, '2026-12-09');

		const review = plan.items.find((item) => item.kind === 'review');
		expect(review).toMatchObject({
			tmdbId: 87739,
			creativeWorkType: 'tv_show',
			date: '2020-11-11',
			rating: 9,
			text: 'Great',
			replaces: {
				collection: 'review',
				rkey: importRkey({ kind: 'review', tmdbId: 784047, date: '2020-11-11' }),
				tmdbId: 784047,
				creativeWorkType: 'movie'
			}
		});
		// A best guess before: the watchlist item is replaced too.
		expect(plan.items.find((item) => item.kind === 'watchlist')).toMatchObject({
			tmdbId: 20861,
			creativeWorkType: 'tv_show',
			replaces: { rkey: importRkey({ kind: 'watchlist', tmdbId: 16858, date: '2020-06-11' }) }
		});
		// The list item keeps its place.
		const entry = plan.items.find((item) => item.kind === 'listItem');
		expect(entry).toMatchObject({ tmdbId: 52103, replaces: { tmdbId: 690 } });
		const list = plan.items.find((item) => item.kind === 'list');
		expect(list).toMatchObject({
			list: { uri: listUri },
			itemOrder: [itemUri(25538), 52103],
			replaced: [{ uri: itemUri(690), entry: 52103 }]
		});
		expect(plan.counts).toMatchObject({
			corrected: 3,
			diary: 0,
			reviews: 0,
			watchlist: 0,
			existing: 1
		});
		expect(plan.lists).toEqual([]);
		expect(plan.previews.diary).toEqual([]);
		expect(plan.previews.watchlist).toEqual([]);
	});

	it('never replaces anything with a best guess, or records it did not write', () => {
		const { state } = firstRun();
		const guess = { ...right, [jazz]: { ...right[jazz], doubtful: true as const } };
		const plan = planImport(data, guess, state, undefined, '2026-12-09');
		expect(plan.items.find((item) => item.kind === 'watchlist')).not.toHaveProperty('replaces');

		const theirs = { ...state, imported: [], importedRecords: [] };
		const own = planImport(data, right, theirs, undefined, '2026-12-09');
		expect(own.items.some((item) => 'replaces' in item && item.replaces)).toBe(false);
		expect(own.counts.corrected).toBe(0);
	});

	it('only replaces a record whose title shares a word with the film', () => {
		const { state } = firstRun();
		const renamed = {
			...state,
			importedRecords: state.importedRecords!.map((record) =>
				record.tmdbId === '784047' ? { ...record, title: 'Something Else' } : record
			)
		};
		const plan = planImport(data, right, renamed, undefined, '2026-12-09');
		expect(plan.items.find((item) => item.kind === 'review')).not.toHaveProperty('replaces');
	});
});
