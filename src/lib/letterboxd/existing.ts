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
import { LIST_COLLECTION } from '$lib/server/log-records';
import { pickWatchlist, watchlistsFor } from '$lib/server/media-state';
import type { ExistingList, ExistingState, ImportedRecord } from './plan';
import { isPlainList, mediaId, reviewKey } from './plan';
import { itemFingerprint, reviewFingerprint } from './keys';
import type { ImportList } from './records';
import type { Receipt } from './ledger.server';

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

function rkeyOfUri(uri: string) {
	return uri.slice(uri.lastIndexOf('/') + 1);
}

/** The plan's view of the person's records (see `loadExistingState`). */
export function existingStateFrom(
	did: Did,
	records: { reviews: RepoRecord[]; lists: RepoRecord[]; items: RepoRecord[] },
	own: StoredList[],
	imported: string[],
	receipts?: ReadonlyMap<string, Receipt>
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

	const importedKeys = new Set(imported);
	const importedRecords: ImportedRecord[] = [];
	function remember(
		record: RepoRecord,
		slot: string,
		value: FilmValue,
		date: unknown,
		fingerprint: string,
		extra = {}
	) {
		const rkey = rkeyOfUri(record.uri);
		if (!importedKeys.has(rkey)) return;
		const tmdbId = value.identifiers?.tmdbId;
		const receipt = receipts?.get(rkey);
		importedRecords.push({
			...(receipt?.source ? { source: receipt.source } : {}),
			verified: Boolean(
				receipt?.cid &&
				receipt.cid === record.cid &&
				record.uri === `at://${did}/${receipt.collection}/${rkey}`
			),
			rkey,
			uri: record.uri,
			slot,
			tmdbId: typeof tmdbId === 'string' ? tmdbId : '',
			creativeWorkType: String(value.creativeWorkType),
			title: typeof value.title === 'string' ? value.title : '',
			date: typeof date === 'string' ? date.slice(0, 10) : '',
			fingerprint,
			...extra
		});
	}

	const state: ExistingState = { reviews: [], watched: [], watchlist: [], liked: [] };
	for (const record of reviews) {
		const value = record.value as FilmValue & Parameters<typeof reviewFingerprint>[0];
		const id = filmId(value);
		if (id === undefined || typeof value.createdAt !== 'string') continue;
		state.reviews.push(reviewKey(id, value.createdAt));
		remember(record, 'review', value, value.createdAt, reviewFingerprint(value), {
			...(typeof value.rating === 'number' ? { rating: value.rating } : {})
		});
	}
	for (const record of items) {
		const value = record.value as FilmValue & {
			listUri?: unknown;
			addedAt?: unknown;
			completedAt?: unknown;
			description?: unknown;
		};
		if (typeof value.listUri !== 'string') continue;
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
		const print = itemFingerprint(value);
		const forType = listsFor[value.creativeWorkType as SupportedCreativeWorkType];
		if (forType.watched.has(value.listUri)) {
			state.watched.push(id);
			remember(record, 'watched', value, value.completedAt ?? value.addedAt, print);
		}
		if (forType.watchlist.has(value.listUri)) {
			state.watchlist.push(id);
			remember(record, 'watchlist', value, value.addedAt, print);
		}
		if (likedUris.has(value.listUri)) {
			state.liked!.push(id);
			remember(record, 'liked', value, value.addedAt, print);
		}
		const list = named.get(value.listUri);
		if (list) {
			if (!list.items[id]) list.items[id] = record.uri;
			remember(record, `list:${value.listUri}`, value, value.addedAt, print);
		}
	}
	state.lists = [...named.values()];
	state.imported = imported;
	state.importedRecords = importedRecords;
	state.rkeys = [...reviews, ...records.lists, ...items].map((record) => rkeyOfUri(record.uri));
	if (receipts) {
		const present = new Set([...reviews, ...records.lists, ...items].map((record) => record.uri));
		state.pending = [];
		state.pendingSources = [];
		state.removedSources = [];
		for (const row of receipts.values()) {
			if (row.pendingId) {
				state.pending.push(row.rkey);
				if (row.source) state.pendingSources.push(row.source);
			} else if (row.source && !present.has(`at://${did}/${row.collection}/${row.rkey}`))
				state.removedSources.push(row.source);
		}
	}
	return state;
}
