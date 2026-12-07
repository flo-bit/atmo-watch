import { describe, expect, it } from 'vitest';
import {
	diaryEntries,
	hasOwnToggle,
	latestRated,
	pickWatchlist,
	toMediaListState
} from './media-state';

const did = 'did:plc:me';
const list = (rkey: string, name: string, listType?: string) => ({
	uri: `at://${did}/social.popfeed.feed.list/${rkey}`,
	name,
	...(listType ? { listType } : {})
});
const watched = list('w', 'Watched Movies', 'watched');
const watchlist = list('wl', 'Watchlist', 'movie_watchlist');
const showWatchlist = list('swl', 'Shows to watch', 'tv_show_watchlist');
const liked = list('l', 'Liked', 'liked');
const custom = list('c', 'Comfort films');
const lists = [watched, watchlist, showWatchlist, liked, custom];

const item = (rkey: string, listUri: string, extra: Record<string, unknown> = {}) => ({
	uri: `at://${did}/social.popfeed.feed.listItem/${rkey}`,
	value: { listUri, addedAt: '2026-01-01T12:00:00.000Z', ...extra }
});
const review = (rkey: string, createdAt: string, rating: number, text = '') => ({
	uri: `at://${did}/social.popfeed.feed.review/${rkey}`,
	value: { createdAt, rating, text }
});

describe('toMediaListState', () => {
	it('reports the toggles and leaves their lists out of the menu', () => {
		const state = toMediaListState(
			lists,
			[item('a', watchlist.uri), item('b', liked.uri), item('c', custom.uri)],
			[],
			'movie'
		);
		expect(state).toEqual({
			lists: [{ uri: custom.uri, name: 'Comfort films', selected: true }],
			watched: false,
			watchlisted: true,
			liked: true,
			rating: 0,
			diaryEntries: 0
		});
	});

	it('uses the latest rated entry and counts diary entries as watched', () => {
		const state = toMediaListState(
			lists,
			[],
			[
				review('1', '2024-01-01T12:00:00.000Z', 8),
				review('2', '2025-01-01T12:00:00.000Z', 0, 'Text only'),
				review('3', '2024-06-01T12:00:00.000Z', 6)
			],
			'movie'
		);
		expect(state.rating).toBe(6);
		expect(state.watched).toBe(true);
		expect(state.diaryEntries).toBe(3);
	});
});

describe('diaryEntries', () => {
	it('counts unrated logs but not plain watched markers', () => {
		const marker = item('m', watched.uri, {
			addedAt: '2026-01-01T12:00:00.000Z',
			completedAt: '2026-01-01T12:00:00.000Z'
		});
		const log = item('g', watched.uri, {
			addedAt: '2026-02-01T09:00:00.000Z',
			completedAt: '2025-12-24T12:00:00.000Z'
		});
		const entries = diaryEntries(
			lists,
			[marker, log],
			[review('r', '2025-01-01T12:00:00.000Z', 7)],
			'movie'
		);
		expect(entries.map((entry) => [entry.kind, entry.uri.split('/').pop()])).toEqual([
			['watched', 'g'],
			['review', 'r']
		]);
		expect(latestRated(entries)?.rating).toBe(7);
	});
});

describe('watchlists', () => {
	it('picks the typed watchlist and ignores the other type', () => {
		expect(pickWatchlist(lists, 'movie')).toBe(watchlist);
		expect(pickWatchlist(lists, 'tv_show')).toBe(showWatchlist);
		expect(pickWatchlist([list('g', 'Watchlist', 'watchlist')], 'tv_show')?.listType).toBe(
			'watchlist'
		);
		expect(pickWatchlist([watched, custom], 'movie')).toBeUndefined();
	});

	it('marks the lists with their own toggle', () => {
		// Every watchlist stays out of the menu, including the other type's.
		expect(lists.filter((entry) => hasOwnToggle(entry, 'movie'))).toEqual([
			watched,
			watchlist,
			showWatchlist,
			liked
		]);
	});
});
