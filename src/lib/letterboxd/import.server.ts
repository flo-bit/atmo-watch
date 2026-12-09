import type { Client } from '@atcute/client';
import { isCanonicalResourceUri, parseCanonicalResourceUri } from '@atcute/lexicons';
import type { CanonicalResourceUri, Did, Nsid, ResourceUri } from '@atcute/lexicons';
import { createTID } from '@svelte-atproto/oauth/helper';
import { contrail } from '$lib/contrail-client.server';
import { posterUrl } from '$lib/images';
import { pickFavoritesList } from '$lib/favorites';
import { isLikedList, LIKED_LIST_NAME, LIKED_LIST_TYPE } from '$lib/liked';
import { defaultWatchedListName, isWatchedList, isWatchlist } from '$lib/lists.server';
import type { ImportLedger } from './ledger.server';
import { findOrCreateList, oldestFirst } from '$lib/server/find-or-create-list';
import { findTitleByName, getReviewRecordMetadata } from '$lib/tmdb.server';
import type { SupportedCreativeWorkType } from '$lib/types';
import {
	pickWatchlist,
	watchlistsFor,
	watchlistType,
	defaultWatchlistName
} from '$lib/server/media-state';
import type { LetterboxdFilm } from './export';
import { filmKey } from './export';
import type {
	ExistingList,
	ExistingState,
	FilmMatch,
	ImportedRecord,
	ImportItem,
	ImportListRecord,
	ImportListRef,
	ImportRatingUpdate,
	ImportReplaced
} from './plan';
import { FAVORITES_LIST, isPlainList, mediaId, reviewKey } from './plan';
import { LIST_COLLECTION, LIST_ITEM_COLLECTION, REVIEW_COLLECTION } from '$lib/server/log-records';
import {
	buildImportList,
	buildImportListEntry,
	buildImportListItem,
	buildImportReview,
	importListItemUri,
	importedList,
	importRkey,
	orderedFilm,
	orderedUri,
	type ImportList,
	type RecordMetadata
} from './records';

const MATCH_CONCURRENCY = 6;
const NOTIFY_BATCH = 25;

export class ImportError extends Error {
	constructor(
		message: string,
		readonly status = 502
	) {
		super(message);
	}
}

type RepoRecord = { uri: string; cid: string; value: unknown };
type StoredList = ImportList & { name: string; itemOrder?: string[] };

async function mapLimit<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>) {
	const results: R[] = new Array(items.length);
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, async () => {
			while (next < items.length) {
				const index = next++;
				results[index] = await run(items[index]);
			}
		})
	);
	return results;
}

/** Matches Letterboxd films to TMDB movies or shows. A failed lookup counts as no match. */
export async function matchFilms(films: LetterboxdFilm[]) {
	const results = await mapLimit(films, MATCH_CONCURRENCY, async (film) => {
		try {
			const found = await findTitleByName(film.name, film.year);
			if (!found) return [filmKey(film), null] as const;
			const poster = posterUrl(found.poster, 'w500');
			const match: FilmMatch = {
				tmdbId: found.tmdbId,
				title: found.title,
				...(poster ? { posterUrl: poster } : {}),
				...(found.year ? { year: found.year } : {}),
				...(found.creativeWorkType === 'tv_show' ? { creativeWorkType: 'tv_show' as const } : {}),
				...(found.exact ? {} : { doubtful: true as const })
			};
			return [filmKey(film), match] as const;
		} catch (cause) {
			console.error('Could not match Letterboxd film', cause);
			return [filmKey(film), null] as const;
		}
	});
	return Object.fromEntries(results) as Record<string, FilmMatch | null>;
}

async function listRepoRecords(client: Client, did: Did, collection: Nsid) {
	const records: RepoRecord[] = [];
	let cursor: string | undefined;
	do {
		const response = await client.get('com.atproto.repo.listRecords', {
			params: { repo: did, collection, cursor, limit: 100 }
		});
		if (!response.ok) throw new ImportError('Could not load your records', response.status);
		records.push(...response.data.records);
		cursor = response.data.cursor;
	} while (cursor);
	return records;
}

function ownLists(records: RepoRecord[], did: Did) {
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

/**
 * What the person already has on their PDS (the source of truth), so the
 * import skips reviews for the same film and date and films already listed.
 */
export async function loadExistingState(
	client: Client,
	did: Did,
	ledger?: ImportLedger
): Promise<ExistingState> {
	const [reviews, lists, items, imported] = await Promise.all([
		listRepoRecords(client, did, REVIEW_COLLECTION),
		listRepoRecords(client, did, LIST_COLLECTION),
		listRepoRecords(client, did, LIST_ITEM_COLLECTION),
		ledger?.load(did).catch((cause) => {
			// Without it the import still skips what exists; it only can't tell what was removed.
			console.error('Could not load the import ledger', cause);
			return [];
		}) ?? []
	]);
	const own = ownLists(lists, did);
	const state = existingStateFrom(did, { reviews, lists, items }, own, imported);
	return state;
}

type FilmValue = {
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
	imported: string[]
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
	function remember(record: RepoRecord, slot: string, value: FilmValue, date: unknown, extra = {}) {
		const rkey = rkeyOfUri(record.uri);
		if (!importedKeys.has(rkey)) return;
		const tmdbId = value.identifiers?.tmdbId;
		importedRecords.push({
			rkey,
			uri: record.uri,
			slot,
			tmdbId: typeof tmdbId === 'string' ? tmdbId : '',
			creativeWorkType: String(value.creativeWorkType),
			title: typeof value.title === 'string' ? value.title : '',
			date: typeof date === 'string' ? date.slice(0, 10) : '',
			...extra
		});
	}

	const state: ExistingState = { reviews: [], watched: [], watchlist: [], liked: [] };
	for (const record of reviews) {
		const value = record.value as FilmValue & {
			createdAt?: unknown;
			rating?: unknown;
			isRevisit?: unknown;
			text?: unknown;
		};
		const id = filmId(value);
		if (id === undefined || typeof value.createdAt !== 'string') continue;
		state.reviews.push(reviewKey(id, value.createdAt));
		remember(record, 'review', value, value.createdAt, {
			...(typeof value.rating === 'number' ? { rating: value.rating } : {}),
			isRevisit: value.isRevisit === true,
			textLength: typeof value.text === 'string' ? value.text.length : 0
		});
	}
	for (const record of items) {
		const value = record.value as FilmValue & {
			listUri?: unknown;
			addedAt?: unknown;
			completedAt?: unknown;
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
		const forType = listsFor[value.creativeWorkType as SupportedCreativeWorkType];
		if (forType.watched.has(value.listUri)) {
			state.watched.push(id);
			remember(record, 'watched', value, value.completedAt ?? value.addedAt);
		}
		if (forType.watchlist.has(value.listUri)) {
			state.watchlist.push(id);
			remember(record, 'watchlist', value, value.addedAt);
		}
		if (likedUris.has(value.listUri)) {
			state.liked!.push(id);
			remember(record, 'liked', value, value.addedAt);
		}
		const list = named.get(value.listUri);
		if (list) {
			if (!list.items[id]) list.items[id] = record.uri;
			remember(record, `list:${value.listUri}`, value, value.addedAt);
		}
	}
	state.lists = [...named.values()];
	state.imported = imported;
	state.importedRecords = importedRecords;
	state.rkeys = [...reviews, ...records.lists, ...items].map((record) => rkeyOfUri(record.uri));
	return state;
}

async function createList(client: Client, did: Did, name: string, listType: string) {
	const response = await contrail.authenticated(client).post('com.atproto.repo.createRecord', {
		input: {
			repo: did,
			collection: LIST_COLLECTION,
			rkey: createTID(),
			record: {
				$type: LIST_COLLECTION,
				name,
				listType,
				createdAt: new Date().toISOString(),
				ordered: false,
				tags: []
			}
		}
	});
	if (!response.ok) {
		throw new RateLimitedOr(response.status, response.headers, 'Could not create a list');
	}
	if (!isCanonicalResourceUri(response.data.uri)) throw new ImportError('Invalid list URI');
	return { uri: response.data.uri, name, listType } satisfies StoredList;
}

type TargetLists = Partial<
	Record<`${'watched' | 'watchlist'}:${SupportedCreativeWorkType}` | 'liked', StoredList>
>;

function typeOf(item: { creativeWorkType?: 'tv_show' }): SupportedCreativeWorkType {
	return item.creativeWorkType ?? 'movie';
}

/** The watched lists, watchlists and Liked list this batch adds to, made when missing. */
async function ensureLists(client: Client, did: Did, items: ImportItem[], own: StoredList[]) {
	const needed = new Set<keyof TargetLists>();
	for (const item of items) {
		if (item.kind === 'watched' || item.kind === 'watchlist')
			needed.add(`${item.kind}:${typeOf(item)}`);
		if (item.kind === 'liked') needed.add('liked');
	}

	// Read again right before creating one, so a list made meanwhile (a heart
	// pressed during the import, another tab) is used instead of a second one.
	const load = async () => ownLists(await listRepoRecords(client, did, LIST_COLLECTION), did);
	const lists: TargetLists = {};
	for (const key of needed) {
		const [kind, type = 'movie'] = key.split(':') as [
			'watched' | 'watchlist' | 'liked',
			SupportedCreativeWorkType?
		];
		const create = () =>
			kind === 'watched'
				? createList(client, did, defaultWatchedListName(type), 'watched')
				: kind === 'watchlist'
					? createList(client, did, defaultWatchlistName(type), watchlistType(type))
					: createList(client, did, LIKED_LIST_NAME, LIKED_LIST_TYPE);
		lists[key] = await findOrCreateList({
			known: own,
			load,
			pick: (candidates) => pickImportLists(candidates, type)[kind],
			create
		});
	}
	return lists;
}

/** A PDS refusal; carries how long to wait when it was a rate limit. */
export class RateLimitedOr extends ImportError {
	readonly retryAfter?: number;

	constructor(status: number, headers: Headers | undefined, message: string) {
		super(status === 429 ? 'Rate limited' : message, status);
		if (status === 429) this.retryAfter = retryAfterSeconds(headers);
	}
}

export function retryAfterSeconds(headers: Headers | undefined, now = Date.now()) {
	const retryAfter = headers?.get('retry-after');
	if (retryAfter) {
		const seconds = Number(retryAfter);
		if (Number.isFinite(seconds)) return Math.max(1, Math.ceil(seconds));
		const date = Date.parse(retryAfter);
		if (!Number.isNaN(date)) return Math.max(1, Math.ceil((date - now) / 1000));
	}
	const reset = Number(headers?.get('ratelimit-reset'));
	if (Number.isFinite(reset) && reset > 0) {
		// Unix seconds (Bluesky PDS) or seconds remaining (IETF draft).
		const seconds = reset > 1e9 ? reset - now / 1000 : reset;
		return Math.max(1, Math.ceil(seconds));
	}
	return 60;
}

async function loadListRecord(client: Client, did: Did, rkey: string) {
	const response = await client.get('com.atproto.repo.getRecord', {
		params: { repo: did, collection: LIST_COLLECTION, rkey }
	});
	if (!response.ok) throw new ImportError('Could not load a list', response.status);
	return { cid: response.data.cid, value: response.data.value as Record<string, unknown> };
}

/** A list's items in the index (it may lag a moment behind the PDS). */
async function indexedListItems(did: Did, listUri: string) {
	const items: { uri: string; creativeWorkType: unknown; tmdbId: unknown }[] = [];
	let cursor: string | undefined;
	do {
		const response = await contrail.get('watch.atmo.listItem.listRecords', {
			params: { actor: did, listUri: listUri as ResourceUri, cursor, limit: 200 }
		});
		if (!response.ok) throw new ImportError('Could not load a list', response.status);
		for (const record of response.data.records) {
			const value = record.value as {
				creativeWorkType?: unknown;
				identifiers?: { tmdbId?: unknown };
			};
			items.push({
				uri: record.uri,
				creativeWorkType: value.creativeWorkType,
				tmdbId: value.identifiers?.tmdbId
			});
		}
		cursor = response.data.cursor;
	} while (cursor);
	return items;
}

/** `uris` without the person's own list items that no longer exist on their PDS. */
async function withoutMissingItems(client: Client, did: Did, listUri: string, uris: string[]) {
	const indexed = new Set((await indexedListItems(did, listUri)).map((item) => item.uri));
	const unknown = uris.filter((uri) => {
		if (indexed.has(uri) || !isCanonicalResourceUri(uri)) return false;
		const parsed = parseCanonicalResourceUri(uri);
		return parsed.repo === did && parsed.collection === LIST_ITEM_COLLECTION;
	});
	const missing = new Set<string>();
	await mapLimit(unknown, MATCH_CONCURRENCY, async (uri) => {
		const response = await client.get('com.atproto.repo.getRecord', {
			params: {
				repo: did,
				collection: LIST_ITEM_COLLECTION,
				rkey: parseCanonicalResourceUri(uri as CanonicalResourceUri).rkey
			}
		});
		if (!response.ok && response.status === 400) missing.add(uri);
	});
	return uris.filter((uri) => !missing.has(uri));
}

/**
 * Puts `added` into `order` where they are in `planned`: after the closest
 * earlier film that is in the list, else before the closest later one.
 */
export function insertByPosition(order: string[], planned: string[], added: string[]) {
	const result = [...order];
	for (const uri of planned) {
		if (!added.includes(uri) || result.includes(uri)) continue;
		const index = planned.indexOf(uri);
		const before = planned
			.slice(0, index)
			.reverse()
			.find((other) => result.includes(other));
		if (before) {
			result.splice(result.indexOf(before) + 1, 0, uri);
			continue;
		}
		const after = planned.slice(index + 1).find((other) => result.includes(other));
		if (after) result.splice(result.indexOf(after), 0, uri);
		else result.push(uri);
	}
	return result;
}

const MAX_SWAP_ATTEMPTS = 3;

/**
 * Adds the films this import created to an existing list's current order.
 * The plan may be days old, so the order is read again here and saved with a
 * compare-and-swap; it comes after the list's films in the plan, so they are
 * saved by now. Entries whose record doesn't exist are dropped. A list an
 * earlier import made keeps Letterboxd's order; any other list gets the new
 * films at the end.
 */
async function updateListOrder(client: Client, did: Did, item: ImportListRecord) {
	const uri = item.list.uri!;
	const { rkey } = parseCanonicalResourceUri(uri as CanonicalResourceUri);
	const planned = item.itemOrder.map((entry) => orderedUri(did, item.list, entry));
	const madeByImport = importedList(item.list) !== undefined;
	// A corrected match takes the old item's place.
	const replacing = new Map(
		(item.replaced ?? []).map(({ uri, entry }) => [uri, orderedUri(did, item.list, entry)])
	);

	for (let attempt = 0; attempt < MAX_SWAP_ATTEMPTS; attempt++) {
		const { cid, value } = await loadListRecord(client, did, rkey);
		const current = Array.isArray(value.itemOrder)
			? value.itemOrder.filter((entry): entry is string => typeof entry === 'string')
			: [];
		const candidates = item.itemOrder.flatMap((entry) =>
			orderedFilm(entry) ? [orderedUri(did, item.list, entry)] : []
		);
		const present = new Set(
			await withoutMissingItems(client, did, uri, [...new Set([...current, ...candidates])])
		);
		const swapped = current.map((entry) => {
			const next = replacing.get(entry);
			return next && present.has(next) ? next : entry;
		});
		const kept = [...new Set(swapped)].filter((entry) => present.has(entry));
		const created = candidates.filter((entry) => present.has(entry));
		const added = created.filter((entry) => !kept.includes(entry));
		const itemOrder = madeByImport ? insertByPosition(kept, planned, added) : [...kept, ...added];
		if (value.ordered === true && itemOrder.join() === current.join()) return;
		// A list with films of its own but no order keeps having none.
		if (current.length === 0 && !madeByImport) {
			const items = await indexedListItems(did, uri);
			if (items.some((entry) => !created.includes(entry.uri))) return;
		}

		const response = await client.post('com.atproto.repo.putRecord', {
			input: {
				repo: did,
				collection: LIST_COLLECTION,
				rkey,
				record: { ...value, ordered: true, itemOrder },
				swapRecord: cid
			}
		});
		if (response.ok) {
			await notifyIndex([uri]);
			return;
		}
		const code = (response.data as { error?: unknown } | undefined)?.error;
		if (code !== 'InvalidSwap') {
			throw new RateLimitedOr(response.status, response.headers, 'Could not save a list');
		}
	}
	throw new ImportError('A list kept changing while saving it', 409);
}

/**
 * Whether the favourites step must be left out because the person's
 * favourites list has films an import didn't put there: they picked some
 * after this import was planned.
 */
async function favoritesTaken(did: Did, own: StoredList[], target: ImportListRef) {
	const current = pickFavoritesList(own.map((list) => ({ ...list, value: list })));
	if (!current) return false;
	const items = await indexedListItems(did, current.uri);
	if (items.length === 0) return false;
	// Films whose key isn't the one an import gives them here are the person's own.
	const list = { ...target, uri: current.uri };
	return items.some(
		(item) =>
			(item.creativeWorkType !== 'movie' && item.creativeWorkType !== 'tv_show') ||
			typeof item.tmdbId !== 'string' ||
			item.uri !==
				importListItemUri(did, {
					list,
					tmdbId: Number(item.tmdbId),
					...(item.creativeWorkType === 'tv_show' ? { creativeWorkType: 'tv_show' as const } : {})
				})
	);
}

function loadMetadata(key: string): Promise<RecordMetadata> {
	const [type, id] = key.split(':') as [SupportedCreativeWorkType, string];
	return getReviewRecordMetadata(Number(id), type);
}

function metadataKey(item: { tmdbId: number; creativeWorkType?: 'tv_show' }) {
	return `${typeOf(item)}:${item.tmdbId}`;
}

const COLLECTIONS = { review: REVIEW_COLLECTION, listItem: LIST_ITEM_COLLECTION } as const;

/**
 * The record an earlier import wrote for a wrong match, if it still holds
 * that film (with its CID, to delete exactly that version).
 */
async function replacedRecord(client: Client, did: Did, replaced: ImportReplaced) {
	const response = await client.get('com.atproto.repo.getRecord', {
		params: { repo: did, collection: COLLECTIONS[replaced.collection], rkey: replaced.rkey }
	});
	if (!response.ok) return null;
	const value = response.data.value as FilmValue;
	if (
		value.creativeWorkType !== replaced.creativeWorkType ||
		value.identifiers?.tmdbId !== String(replaced.tmdbId)
	) {
		return null;
	}
	return {
		cid: response.data.cid as string | undefined,
		value: response.data.value as Record<string, unknown>
	};
}

/**
 * Sets a review an earlier import wrote to the person's current rating,
 * if it still has the rating that import gave it and holds the same film.
 */
async function updateRating(client: Client, did: Did, item: ImportRatingUpdate) {
	const response = await client.get('com.atproto.repo.getRecord', {
		params: { repo: did, collection: REVIEW_COLLECTION, rkey: item.rkey }
	});
	if (!response.ok) return false;
	const value = response.data.value as FilmValue & { rating?: unknown };
	if (
		value.creativeWorkType !== typeOf(item) ||
		value.identifiers?.tmdbId !== String(item.tmdbId) ||
		value.rating !== item.from
	) {
		return false;
	}
	const put = await client.post('com.atproto.repo.putRecord', {
		input: {
			repo: did,
			collection: REVIEW_COLLECTION,
			rkey: item.rkey,
			record: { ...(response.data.value as Record<string, unknown>), rating: item.rating },
			swapRecord: response.data.cid
		}
	});
	if (put.ok) return true;
	const code = (put.data as { error?: unknown } | undefined)?.error;
	// Changed meanwhile: the person's edit stays.
	if (code === 'InvalidSwap') return false;
	throw new RateLimitedOr(put.status, put.headers, 'Could not update a rating');
}

async function existingRkeys(
	client: Client,
	did: Did,
	writes: { collection: Nsid; rkey: string }[]
) {
	const found = await Promise.all(
		writes.map(async (write) => {
			const response = await client.get('com.atproto.repo.getRecord', {
				params: { repo: did, collection: write.collection, rkey: write.rkey }
			});
			return response.ok ? write.rkey : null;
		})
	);
	return new Set(found.filter((rkey) => rkey !== null));
}

async function notifyIndex(uris: string[]) {
	for (let index = 0; index < uris.length; index += NOTIFY_BATCH) {
		try {
			const response = await contrail.post('watch.atmo.notifyOfUpdate', {
				input: { uris: uris.slice(index, index + NOTIFY_BATCH) as ResourceUri[] }
			});
			if (!response.ok) console.error('Contrail notify failed', response.status);
		} catch (cause) {
			// Jetstream ingestion still picks the records up later.
			console.error('Contrail notify failed', cause);
		}
	}
}

/**
 * Writes one batch with a single applyWrites call and tells the embedded
 * index about the new records. Record keys are derived from each item, so a
 * batch retried after an unclear failure skips what already landed.
 */
function ownListUri(uri: string, did: Did) {
	if (!isCanonicalResourceUri(uri)) return false;
	const parsed = parseCanonicalResourceUri(uri);
	return parsed.repo === did && parsed.collection === LIST_COLLECTION;
}

export async function writeImportBatch(
	client: Client,
	did: Did,
	items: ImportItem[],
	ledger?: ImportLedger
) {
	const orderUpdates: ImportListRecord[] = [];
	for (const item of items) {
		if ('list' in item && item.list.uri && !ownListUri(item.list.uri, did)) {
			throw new ImportError('You can only add to your own lists', 403);
		}
	}
	const hasFavorites = items.some(
		(item) => 'list' in item && item.list.listType === FAVORITES_LIST.listType
	);
	const needsLists =
		hasFavorites || items.some((item) => ['watched', 'watchlist', 'liked'].includes(item.kind));
	const own = needsLists ? ownLists(await listRepoRecords(client, did, LIST_COLLECTION), did) : [];
	let skipped = 0;
	if (hasFavorites) {
		const target = items.find(
			(item) => 'list' in item && item.list.listType === FAVORITES_LIST.listType
		) as { list: ImportListRef };
		if (await favoritesTaken(did, own, target.list)) {
			// They picked favourites since this import was planned: keep theirs.
			const before = items.length;
			items = items.filter(
				(item) => !('list' in item && item.list.listType === FAVORITES_LIST.listType)
			);
			skipped += before - items.length;
		}
	}
	const lists = await ensureLists(client, did, items, own);
	const metadata = new Map<string, RecordMetadata>();
	const failed: string[] = [];
	const films = items.flatMap((item) =>
		item.kind === 'list' || item.kind === 'rating' ? [] : [metadataKey(item)]
	);
	await mapLimit([...new Set(films)], MATCH_CONCURRENCY, async (key) => {
		try {
			metadata.set(key, await loadMetadata(key));
		} catch (cause) {
			console.error('Could not load metadata for import', cause);
			failed.push(key);
		}
	});

	type Write =
		| {
				$type: 'com.atproto.repo.applyWrites#create';
				collection: Nsid;
				rkey: string;
				value: Record<string, unknown>;
		  }
		| {
				$type: 'com.atproto.repo.applyWrites#delete';
				collection: Nsid;
				rkey: string;
		  };
	const create = (collection: Nsid, rkey: string, value: Record<string, unknown>): Write => ({
		$type: 'com.atproto.repo.applyWrites#create',
		collection,
		rkey,
		value
	});

	// Earlier records of wrong matches go in the same applyWrites as their
	// replacements, so neither lands without the other.
	const deletes: Write[] = [];
	const deletedUris: string[] = [];
	async function replace(replaced: ImportReplaced | undefined) {
		if (!replaced || !ours.has(replaced.rkey)) return;
		const found = await replacedRecord(client, did, replaced);
		if (!found) return;
		deletes.push({
			$type: 'com.atproto.repo.applyWrites#delete',
			collection: COLLECTIONS[replaced.collection],
			rkey: replaced.rkey
		});
		deletedUris.push(`at://${did}/${COLLECTIONS[replaced.collection]}/${replaced.rkey}`);
	}

	// Only records an import wrote (the ledger knows them) are ever changed or replaced.
	const touches = items.flatMap((item) =>
		item.kind === 'rating'
			? [item.rkey]
			: 'replaces' in item && item.replaces
				? [item.replaces.rkey]
				: []
	);
	const ours = new Set(
		touches.length > 0 && ledger
			? await ledger.load(did).catch((cause) => {
					console.error('Could not load the import ledger', cause);
					return [];
				})
			: []
	);

	let updated = 0;
	const writes: Write[] = [];
	for (const item of items) {
		if (item.kind === 'rating') {
			if (ours.has(item.rkey) && (await updateRating(client, did, item))) {
				updated++;
				await notifyIndex([`at://${did}/${REVIEW_COLLECTION}/${item.rkey}`]);
			}
			continue;
		}
		if (item.kind === 'list') {
			if (!item.list.uri) {
				writes.push(
					create(
						LIST_COLLECTION,
						importRkey({ kind: 'list', list: item.list }),
						buildImportList(item, did)
					)
				);
				continue;
			}
			// An existing list gets its new order once the batch has landed.
			orderUpdates.push(item);
			continue;
		}
		const meta = metadata.get(metadataKey(item));
		if (!meta) continue;
		if (item.kind === 'review') {
			writes.push(create(REVIEW_COLLECTION, importRkey(item), buildImportReview(item, meta)));
		} else if (item.kind === 'listItem') {
			writes.push(
				create(
					LIST_ITEM_COLLECTION,
					importRkey({ ...item, kind: 'listItem' }),
					buildImportListEntry(item, did, meta)
				)
			);
		} else {
			const key: keyof TargetLists =
				item.kind === 'liked' ? 'liked' : `${item.kind}:${typeOf(item)}`;
			const list = lists[key];
			if (!list) continue;
			writes.push(
				create(LIST_ITEM_COLLECTION, importRkey(item), buildImportListItem(item, list, meta))
			);
		}
		await replace(item.replaces);
	}

	let pending = [...writes, ...deletes];
	// Record keys that are on the PDS after this batch, for the client's record of what it imported.
	const landed: string[] = [];
	for (let attempt = 0; pending.length > 0; attempt++) {
		const response = await client.post('com.atproto.repo.applyWrites', {
			input: { repo: did, writes: pending }
		});
		if (response.ok) {
			const uris = (response.data.results ?? []).flatMap((result) =>
				'uri' in result && typeof result.uri === 'string' ? [result.uri] : []
			);
			await notifyIndex([...uris, ...deletedUris]);
			break;
		}
		if (response.status === 429 || attempt > 0) {
			throw new RateLimitedOr(response.status, response.headers, 'Could not save this batch');
		}
		// A previous attempt may have landed: drop records that already exist and retry once.
		const existing = await existingRkeys(client, did, pending);
		if (existing.size === 0) {
			throw new RateLimitedOr(response.status, response.headers, 'Could not save this batch');
		}
		// Its deletes landed with it; any left would fail on a missing record.
		const landedCreates = pending.filter(
			(write) => write.$type === 'com.atproto.repo.applyWrites#create' && existing.has(write.rkey)
		);
		skipped += landedCreates.length;
		landed.push(...landedCreates.map((write) => write.rkey));
		pending = pending.filter(
			(write) => write.$type === 'com.atproto.repo.applyWrites#create' && !existing.has(write.rkey)
		);
		if (pending.length > 0 && deletes.length > 0) {
			// Deletes whose record is still there go along again.
			const still = await existingRkeys(client, did, deletes);
			pending.push(...deletes.filter((write) => still.has(write.rkey)));
		}
	}

	for (const item of orderUpdates) await updateListOrder(client, did, item);

	landed.push(
		...pending.flatMap((write) =>
			write.$type === 'com.atproto.repo.applyWrites#create' ? [write.rkey] : []
		)
	);
	if (ledger) {
		try {
			await ledger.add(did, landed);
		} catch (cause) {
			console.error('Could not save the import ledger', cause);
		}
	}
	// Lists themselves are not counted as imported entries.
	const written = pending.filter(
		(write) =>
			write.$type === 'com.atproto.repo.applyWrites#create' && write.collection !== LIST_COLLECTION
	).length;
	return { written, updated, skipped, failed: failed.length };
}
