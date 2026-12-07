import type { MediaIdentity } from './types';
import { mediaKey } from './utils';

/** Letterboxd's "favourite four": the profile shows this many items of the favorites list. */
export const FAVORITE_SLOTS = 4;
export const FAVORITES_LIST_TYPE = 'favorites';
export const FAVORITES_LIST_NAME = 'Favorites';

/** Only `listType: "favorites"` counts; a list merely named "Favorites" is the person's own. */
export function isFavoritesList(list: { name?: unknown; listType?: unknown }) {
	return list.listType === FAVORITES_LIST_TYPE;
}

/**
 * The person's favourites list when they have several `listType: "favorites"`
 * lists: the newest one (highest rkey, as rkeys are TIDs). Other favorites lists
 * are shown as normal lists.
 */
export function pickFavoritesList<T extends { uri: string; value: unknown }>(
	lists: T[]
): T | undefined {
	let newest: T | undefined;
	for (const list of lists) {
		if (!isFavoritesList((list.value ?? {}) as { listType?: unknown })) continue;
		if (!newest || rkeyOf(list.uri) > rkeyOf(newest.uri)) newest = list;
	}
	return newest;
}

function rkeyOf(uri: string) {
	return uri.slice(uri.lastIndexOf('/') + 1);
}

export type FavoriteItem = MediaIdentity & { uri: string };

export type FavoritesPlan = {
	/** Titles to add; their new item URIs replace `null` entries in `order`. */
	create: MediaIdentity[];
	/** Items to delete: displaced favourites and duplicates. */
	remove: string[];
	/** The new `itemOrder`; `null` marks a slot for a created item, in `create` order. */
	order: Array<string | null>;
};

/**
 * Replace the first favourites of an ordered list with `desired`, keeping
 * existing items for titles that stay, and anything after the first four.
 */
export function planFavorites(current: FavoriteItem[], desired: MediaIdentity[]): FavoritesPlan {
	const wanted = new Set<string>();
	const picks = desired.filter((media) => {
		const key = mediaKey(media);
		if (wanted.has(key)) return false;
		wanted.add(key);
		return true;
	});

	const byKey = new Map<string, FavoriteItem>();
	const remove: string[] = [];
	for (const item of current) {
		const key = mediaKey(item);
		if (byKey.has(key)) remove.push(item.uri);
		else byKey.set(key, item);
	}

	const shown = new Set(current.slice(0, FAVORITE_SLOTS).map((item) => item.uri));
	const create: MediaIdentity[] = [];
	const order: Array<string | null> = picks.map((media) => {
		const existing = byKey.get(mediaKey(media));
		if (existing) return existing.uri;
		create.push({ creativeWorkType: media.creativeWorkType, tmdbId: media.tmdbId });
		return null;
	});

	for (const item of byKey.values()) {
		if (wanted.has(mediaKey(item))) continue;
		// A favourite taken out of the shown four is removed; the rest of a longer list stays.
		if (shown.has(item.uri)) remove.push(item.uri);
		else order.push(item.uri);
	}

	return { create, remove, order };
}

/**
 * The saved `itemOrder`: `order` for the films and shows saveFavorites manages,
 * then every other URI of the previous order (books, games, ...) in its old order.
 */
export function mergeItemOrder(
	order: string[],
	managed: Iterable<string>,
	previous: unknown
): string[] {
	const skip = new Set([...managed, ...order]);
	const kept = (Array.isArray(previous) ? previous : []).filter(
		(uri): uri is string => typeof uri === 'string' && !skip.has(uri)
	);
	return [...order, ...new Set(kept)];
}
