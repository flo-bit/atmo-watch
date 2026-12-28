import {
	defaultWatchedListName,
	isWatchedList,
	pickFavoritesList,
	type SupportedCreativeWorkType
} from '@atmo-dev/kit/watch-data';
import { isCanonicalResourceUri, parseCanonicalResourceUri } from '@atcute/lexicons';
import type { Did } from '@atcute/lexicons';
import { isLikedList } from '$lib/liked';
import { oldestFirst } from '$lib/server/find-or-create-list';
import { isWatchedMarker, LIST_COLLECTION } from '$lib/server/log-records';
import { pickWatchlist, watchlistsFor } from '$lib/server/media-state';
import type { ExistingList, ExistingState } from './plan';
import { isPlainList, mediaId, reviewKey } from './plan';

import type { ImportList } from './records';

/** What a person has, as the import reads it from their PDS (pure, so scripts can use it too). */

export type RepoRecord = { uri: string; cid: string; value: unknown };
export type StoredList = ImportList & { name: string; itemOrder?: string[] };

export function ownLists(records: RepoRecord[], did: Did) {
	return records.flatMap((record): StoredList[] => {
		const value = record.value as { $type?: unknown; name?: unknown; listType?: unknown };
		if (value.$type !== LIST_COLLECTION || typeof value.name !== 'string') return [];
		if (!isCanonicalResourceUri(record.uri)) return [];
		const parsed = parseCanonicalResourceUri(record.uri);
		if (parsed.repo !== did || parsed.collection !== LIST_COLLECTION) return [];
		const itemOrder = (value as { itemOrder?: unknown }).itemOrder;
		return [
			{
				uri: record.uri,
				name: value.name.trim(),
				...(typeof value.listType === 'string' && value.listType
					? { listType: value.listType }
					: {}),
				...(Array.isArray(itemOrder)
					? { itemOrder: itemOrder.filter((uri) => typeof uri === 'string') }
					: {})
			}
		];
	});
}

/**
 * The watched list and watchlist the import adds movies (or shows) to,
 * preferring typed ones; among equals the oldest, like the title page's
 * toggles (which also put shows in a typed watched list named for movies).
 */
export function pickImportLists(all: StoredList[], type: SupportedCreativeWorkType = 'movie') {
	const lists = oldestFirst(all);
	const watched = lists.filter((list) => isWatchedList(list, type));
	const watchlists = watchlistsFor(lists, type);
	return {
		watched:
			watched.find((list) => list.listType === 'watched') ??
			watched.find((list) => list.name === defaultWatchedListName(type)),
		watchlist: pickWatchlist(lists, type),
		liked: lists.find(isLikedList),
		allWatched: watched,
		allWatchlists: watchlists
	};
}

export type FilmValue = {
	creativeWorkType?: unknown;
	identifiers?: { tmdbId?: unknown };
	title?: unknown;
};

/** `mediaId` of a movie or show record; undefined for anything else. */
function filmId(value: FilmValue) {
	const tmdbId = value.identifiers?.tmdbId;
	if (typeof tmdbId !== 'string' || !/^\d+$/.test(tmdbId)) return undefined;
	if (value.creativeWorkType === 'movie') return tmdbId;
	if (value.creativeWorkType === 'tv_show')
		return mediaId({ tmdbId: Number(tmdbId), creativeWorkType: 'tv_show' });
	return undefined;
}

export function existingStateFrom(
	records: { reviews: RepoRecord[]; lists: RepoRecord[]; items: RepoRecord[] },
	own: StoredList[]
): ExistingState {
	const { reviews, items } = records;
	// The watched lists and watchlists that hold each kind of title.
	const listsFor = Object.fromEntries(
		(['movie', 'tv_show'] as const).map((type) => {
			const picked = pickImportLists(own, type);
			return [
				type,
				{
					watched: new Set(picked.allWatched.map((list) => list.uri as string)),
					watchlist: new Set(picked.allWatchlists.map((list) => list.uri as string))
				}
			];
		})
	) as Record<SupportedCreativeWorkType, { watched: Set<string>; watchlist: Set<string> }>;
	const likedUris = new Set(own.filter(isLikedList).map((list) => list.uri as string));
	// Imported lists match the favourites list (the one the profile shows), or
	// a list without a type by name.
	const favoritesUri = pickFavoritesList(own.map((list) => ({ ...list, value: list })))?.uri;
	const named = new Map<string, ExistingList>(
		own
			.filter((list) => isPlainList(list) || list.uri === favoritesUri)
			.map((list) => [
				list.uri,
				{
					uri: list.uri,
					name: list.name,
					...(list.listType ? { listType: list.listType } : {}),
					...(list.itemOrder ? { itemOrder: list.itemOrder } : {}),
					items: {}
				}
			])
	);

	const state: ExistingState = {
		reviews: [],
		unrated: [],
		watched: [],
		watchlist: [],
		liked: [],
		rkeys: [...reviews, ...records.lists, ...items].map(({ uri }) =>
			uri.slice(uri.lastIndexOf('/') + 1)
		)
	};
	for (const record of reviews) {
		const value = record.value as FilmValue & { createdAt?: unknown };
		const id = filmId(value);
		if (id !== undefined && typeof value.createdAt === 'string')
			state.reviews.push(reviewKey(id, value.createdAt));
	}
	const parents = new Set(records.lists.map(({ uri }) => uri));
	const missingParents = new Set<string>();
	for (const record of items) {
		const value = record.value as FilmValue & {
			listUri?: unknown;
			addedAt?: unknown;
			completedAt?: unknown;
		};
		if (typeof value.listUri !== 'string') continue;
		if (!parents.has(value.listUri) && isCanonicalResourceUri(value.listUri)) {
			const { repo, collection, rkey } = parseCanonicalResourceUri(value.listUri);
			if (collection === LIST_COLLECTION && record.uri.startsWith(`at://${repo}/`))
				missingParents.add(rkey);
		}
		const listed = named.get(value.listUri);
		const id = filmId(value);
		if (listed && id === undefined) {
			// A book or game list: films never go in there.
			listed.otherMedia = true;
		}
		if (value.listUri === favoritesUri && id === undefined) {
			// Something else in the favourites still means they have favourites.
			named.get(favoritesUri)!.items[
				`${String(value.creativeWorkType)}:${String(value.identifiers?.tmdbId)}`
			] = record.uri;
		}
		if (id === undefined) continue;
		const forType = listsFor[value.creativeWorkType as SupportedCreativeWorkType];
		if (forType.watched.has(value.listUri)) {
			state.watched.push(id);
			if (typeof value.completedAt === 'string' && !isWatchedMarker(value))
				state.unrated!.push(reviewKey(id, value.completedAt));
		}
		if (forType.watchlist.has(value.listUri)) state.watchlist.push(id);
		if (likedUris.has(value.listUri)) state.liked!.push(id);
		if (listed && !listed.items[id]) listed.items[id] = record.uri;
	}
	state.lists = [...named.values()];
	state.missingParents = [...missingParents];
	return state;
}
