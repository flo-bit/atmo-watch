import { describe, expect, it } from 'vitest';
import { isFavoritesList, mergeItemOrder, pickFavoritesList, planFavorites } from './favorites';

const movie = (tmdbId: number) => ({ creativeWorkType: 'movie' as const, tmdbId });
const item = (tmdbId: number) => ({ ...movie(tmdbId), uri: `at://did:plc:a/item/${tmdbId}` });

describe('favourites', () => {
	it('recognises favourites lists', () => {
		expect(isFavoritesList({ name: 'Anything', listType: 'favorites' })).toBe(true);
		expect(isFavoritesList({ name: 'Favorites' })).toBe(false);
		expect(isFavoritesList({ name: 'Favorites', listType: 'watchlist' })).toBe(false);
	});

	it('creates a new list order from nothing', () => {
		expect(planFavorites([], [movie(1), movie(2)])).toEqual({
			create: [movie(1), movie(2)],
			remove: [],
			order: [null, null]
		});
	});

	it('reorders and replaces a slot, keeping items past the first four', () => {
		const current = [item(1), item(2), item(3), item(4), item(5)];
		expect(planFavorites(current, [movie(2), movie(1), movie(9), movie(4)])).toEqual({
			create: [movie(9)],
			remove: [item(3).uri],
			order: [item(2).uri, item(1).uri, null, item(4).uri, item(5).uri]
		});
	});

	it('promotes a later item without duplicating it and drops duplicates', () => {
		const current = [item(1), item(2), { ...item(1), uri: 'at://dup' }, item(3), item(5)];
		expect(planFavorites(current, [movie(5), movie(5)])).toEqual({
			create: [],
			remove: ['at://dup', item(1).uri, item(2).uri, item(3).uri],
			order: [item(5).uri]
		});
	});

	it('picks the newest favorites list', () => {
		const list = (rkey: string, listType?: string) => ({
			uri: `at://did:plc:a/social.popfeed.feed.list/${rkey}`,
			value: { listType }
		});
		const lists = [
			list('3aaa', 'favorites'),
			list('3zzz'),
			list('3ccc', 'favorites'),
			list('3bbb', 'favorites')
		];
		expect(pickFavoritesList(lists)).toBe(lists[2]);
		expect(pickFavoritesList([list('3aaa', 'watchlist')])).toBeUndefined();
	});

	it('keeps unmanaged items in the item order', () => {
		expect(
			mergeItemOrder(
				['f2', 'f1', 'new'],
				['f1', 'f2', 'gone'],
				['f1', 'book', 'f2', 'gone', 'game', 'book']
			)
		).toEqual(['f2', 'f1', 'new', 'book', 'game']);
		expect(mergeItemOrder(['f1'], ['f1'], undefined)).toEqual(['f1']);
	});
});
