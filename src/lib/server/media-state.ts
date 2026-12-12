import {
	isWatchedList,
	isWatchlist,
	type SupportedCreativeWorkType
} from '@atmo-dev/kit/watch-data';
import { isLikedList } from '$lib/liked';
import { isWatchedMarker } from '$lib/server/log-records';

export function watchlistType(creativeWorkType: SupportedCreativeWorkType) {
	return creativeWorkType === 'movie' ? 'movie_watchlist' : 'tv_show_watchlist';
}

export function defaultWatchlistName(creativeWorkType: SupportedCreativeWorkType) {
	return creativeWorkType === 'movie' ? 'Watchlist' : 'Show Watchlist';
}

/** Watchlists that can hold this kind of title (not the other type's typed watchlist). */
export function watchlistsFor<T extends { name: string; listType?: string }>(
	lists: T[],
	creativeWorkType: SupportedCreativeWorkType
) {
	const otherType = watchlistType(creativeWorkType === 'movie' ? 'tv_show' : 'movie');
	return lists.filter((list) => isWatchlist(list) && list.listType !== otherType);
}

/** The watchlist a new title goes into, preferring the typed one, then popfeed's generic one. */
export function pickWatchlist<T extends { name: string; listType?: string }>(
	lists: T[],
	creativeWorkType: SupportedCreativeWorkType
) {
	const candidates = watchlistsFor(lists, creativeWorkType);
	return (
		candidates.find((list) => list.listType === watchlistType(creativeWorkType)) ??
		candidates.find((list) => list.listType === 'watchlist') ??
		candidates[0]
	);
}

/** Lists with their own toggle on the title page; the "add to list" menu leaves them out. */
export function hasOwnToggle(
	list: { name: string; listType?: string },
	creativeWorkType: SupportedCreativeWorkType
) {
	return isWatchedList(list, creativeWorkType) || isLikedList(list) || isWatchlist(list);
}

export type StateList = { uri: string; name: string; listType?: string };
export type StateItem = {
	uri: string;
	cid?: string;
	value: { listUri?: unknown; addedAt?: unknown; completedAt?: unknown };
};
export type StateReview = {
	uri: string;
	cid?: string;
	value: { rating?: unknown; text?: unknown; createdAt?: unknown };
};

export type DiaryEntryRef = {
	uri: string;
	kind: 'review' | 'watched';
	createdAt: string;
	rating: number;
	hasText: boolean;
};

function validRating(value: unknown) {
	return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 10
		? value
		: 0;
}

/**
 * A person's diary entries for one title, newest first: their reviews and
 * unrated logs (watched-list items that are not plain "watched" markers).
 */
export function diaryEntries(
	lists: StateList[],
	items: StateItem[],
	reviews: StateReview[],
	creativeWorkType: SupportedCreativeWorkType
): DiaryEntryRef[] {
	const watchedUris = new Set(
		lists.filter((list) => isWatchedList(list, creativeWorkType)).map((list) => list.uri)
	);
	const entries: DiaryEntryRef[] = [
		...reviews.flatMap((review): DiaryEntryRef[] =>
			typeof review.value.createdAt === 'string'
				? [
						{
							uri: review.uri,
							kind: 'review',
							createdAt: review.value.createdAt,
							rating: validRating(review.value.rating),
							hasText: typeof review.value.text === 'string' && review.value.text.trim() !== ''
						}
					]
				: []
		),
		...items.flatMap((item): DiaryEntryRef[] =>
			typeof item.value.listUri === 'string' &&
			watchedUris.has(item.value.listUri) &&
			!isWatchedMarker(item.value) &&
			typeof item.value.completedAt === 'string'
				? [
						{
							uri: item.uri,
							kind: 'watched',
							createdAt: item.value.completedAt,
							rating: 0,
							hasText: false
						}
					]
				: []
		)
	];
	return entries.sort(
		(left, right) =>
			(Date.parse(right.createdAt) || 0) - (Date.parse(left.createdAt) || 0) ||
			(right.uri > left.uri ? 1 : right.uri < left.uri ? -1 : 0)
	);
}

/** The entry holding the person's current rating: the latest rated one. */
export function latestRated(entries: DiaryEntryRef[]) {
	return entries.find((entry) => entry.rating > 0);
}

type Target = { uri: string; cid: string };
export type MediaListState = {
	ratingTarget?: Target;
	latestTarget?: Target;
	watchlistTargets?: Target[];
	/** Lists for the "add to list" menu (without watched, watchlist and liked lists). */
	lists: Array<{ uri: string; name: string; selected: boolean }>;
	watched: boolean;
	watchlisted: boolean;
	liked: boolean;
	/** Current rating, 1–10; 0 when unrated. */
	rating: number;
	/** Diary entries for this title; while there are any, it stays watched. */
	diaryEntries: number;
};

export function toMediaListState(
	lists: StateList[],
	items: StateItem[],
	reviews: StateReview[],
	creativeWorkType: SupportedCreativeWorkType
): MediaListState {
	const selectedUris = new Set(items.map((item) => item.value.listUri));
	const has = (predicate: (list: StateList) => boolean) =>
		lists.some((list) => predicate(list) && selectedUris.has(list.uri));
	const entries = diaryEntries(lists, items, reviews, creativeWorkType);
	const target = (entry?: DiaryEntryRef) => {
		if (!entry) return undefined;
		const cid = (entry.kind === 'review' ? reviews : items).find(
			(row) => row.uri === entry.uri
		)?.cid;
		return cid ? { uri: entry.uri, cid } : undefined;
	};
	const watchlists = new Set(watchlistsFor(lists, creativeWorkType).map((list) => list.uri));
	const watchlistTargets = items.flatMap(({ uri, cid, value }) =>
		cid && typeof value.listUri === 'string' && watchlists.has(value.listUri) ? [{ uri, cid }] : []
	);

	return {
		ratingTarget: target(latestRated(entries)),
		latestTarget: target(entries[0]),
		...(watchlistTargets.length ? { watchlistTargets } : {}),
		lists: lists
			.filter((list) => !hasOwnToggle(list, creativeWorkType))
			.map((list) => ({ uri: list.uri, name: list.name, selected: selectedUris.has(list.uri) })),
		watched: entries.length > 0 || has((list) => isWatchedList(list, creativeWorkType)),
		watchlisted: has((list) => watchlistsFor([list], creativeWorkType).length > 0),
		liked: has(isLikedList),
		rating: latestRated(entries)?.rating ?? 0,
		diaryEntries: entries.length
	};
}
