import type { SupportedCreativeWorkType } from './types';

export function defaultWatchedListName(creativeWorkType: SupportedCreativeWorkType) {
	return creativeWorkType === 'movie' ? 'Watched Movies' : 'Watched Shows';
}

export function isWatchedList(
	list: { name: string; listType?: string },
	creativeWorkType: SupportedCreativeWorkType
) {
	return list.listType === 'watched' || list.name === defaultWatchedListName(creativeWorkType);
}

const WATCHLIST_TYPES = new Set(['watchlist', 'movie_watchlist', 'tv_show_watchlist']);

/** A list of titles someone wants to watch, whichever app created it. */
export function isWatchlist(list: { name: string; listType?: string }) {
	return list.listType ? WATCHLIST_TYPES.has(list.listType) : /watchlist/i.test(list.name);
}
