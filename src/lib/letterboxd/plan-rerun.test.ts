import { describe, expect, it } from 'vitest';
import { filmKey, type LetterboxdExport } from './export';
import { importRkey } from './keys';
import { planImport, type ExistingState } from './plan';

const film = { name: '45 Years', year: 2015 };
const match = { tmdbId: 1, title: film.name };
const matches = { [filmKey(film)]: match };
const date = '2024-01-01';
const log = { ...film, watchedDate: date, rating: 4, rewatch: false, tags: [], review: 'Original' };
const data: LetterboxdExport = {
	logs: [
		log,
		{ ...log, rewatch: true, rating: 3, review: 'Again' },
		{ ...log, rewatch: true, watchedDate: '2024-02-01' }
	],
	ratings: [{ ...film, date: '2024-02-01', rating: 3.5 }],
	watched: [],
	watchlist: [],
	liked: [],
	favorites: [],
	unresolvedFavorites: [],
	lists: []
};
const existing: ExistingState = { reviews: [`1|${date}`], watched: [], watchlist: [] };

describe('repeat imports', () => {
	it('preserves repeated diary watches, including two on one day, with stable distinct keys', () => {
		const first = planImport(data, matches);
		expect(first.items).toMatchObject([
			{ kind: 'review', text: 'Original', rating: 8 },
			{ kind: 'review', text: 'Again', isRevisit: true, rating: 6 },
			{ kind: 'review', date: '2024-02-01', rating: 7 }
		]);
		const keys = first.items.map(importRkey);
		expect(new Set(keys).size).toBe(3);
		expect(keys[0]).toBe(importRkey({ kind: 'review', tmdbId: 1, date }));
		expect(planImport(data, matches).items.map(importRkey)).toEqual(keys);
		expect(planImport(data, matches, { ...existing, rkeys: keys }).items).toEqual([]);
	});

	it('preserves repeated unrated diary rows even on a previously watched film', () => {
		const logs = data.logs.map((row) => ({ ...row, rating: null, review: '' }));
		const plan = planImport({ ...data, logs, ratings: [] }, matches, {
			...existing,
			reviews: [],
			watched: ['1'],
			unrated: [`1|${date}`]
		});
		expect(plan.items).toMatchObject([
			{ kind: 'watched', diary: true, occurrence: 1 },
			{ kind: 'watched', diary: true, date: '2024-02-01' }
		]);
	});

	it.each([date, '2024-01-03'])('skips a watched alias of a diary match on %s', (day) => {
		const alias = { name: 'Alias', year: 2015, date: day };
		const plan = planImport(
			{ ...data, logs: [{ ...log, rating: null, review: '' }], ratings: [], watched: [alias] },
			{ ...matches, [filmKey(alias)]: match }
		);
		expect(plan.items).toMatchObject([{ kind: 'watched', diary: true }]);
	});

	it.each([date, '2024-01-03'])('deduplicates a non-diary rating alias dated %s', (day) => {
		const rating = { ...film, date, rating: 4 };
		const alias = { ...rating, name: 'Alias', date: day };
		const plan = planImport(
			{ ...data, logs: [], ratings: [rating, alias] },
			{ ...matches, [filmKey(alias)]: match }
		);
		expect(plan.items).toMatchObject([{ kind: 'review', rating: 8 }]);
		expect(plan.counts.ratings).toBe(1);
	});

	it('one existing manual review covers only one watch', () => {
		const plan = planImport(data, matches, existing);
		expect(plan.counts).toMatchObject({ diary: 2, existing: 1 });
		expect(plan.items[0]).toMatchObject({ text: 'Again' });
	});

	it('reimports the missing first watch when the second still exists', () => {
		const [, second] = planImport(data, matches).items;
		const plan = planImport(data, matches, { ...existing, rkeys: [importRkey(second)] });
		expect(plan.items).toMatchObject([{ text: 'Original' }, { date: '2024-02-01' }]);
	});

	it('does not convert an edited review back to the exported rating or date', () => {
		const one = { ...data, logs: [log] };
		const [review] = planImport(one, matches).items;
		expect(
			planImport(one, matches, {
				...existing,
				reviews: ['2|2024-03-01'],
				rkeys: [importRkey(review)]
			}).items
		).toEqual([]);
	});
});
