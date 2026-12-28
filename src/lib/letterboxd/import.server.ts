import {
	defaultWatchedListName,
	pickFavoritesList,
	posterUrl,
	type SupportedCreativeWorkType
} from '@atmo-dev/kit/watch-data';
import type { Client } from '@atcute/client';
import { isCid } from '@atcute/lexicons/syntax';
import { isCanonicalResourceUri, parseCanonicalResourceUri } from '@atcute/lexicons';
import type { CanonicalResourceUri, Did, Nsid, ResourceUri } from '@atcute/lexicons';
import { createTID } from '@svelte-atproto/oauth/helper';
import { contrail } from '$lib/contrail-client.server';
import { LIKED_LIST_NAME, LIKED_LIST_TYPE } from '$lib/liked';
import { findOrCreateList } from '$lib/server/find-or-create-list';
import { LIST_COLLECTION, LIST_ITEM_COLLECTION, REVIEW_COLLECTION } from '$lib/server/log-records';
import { defaultWatchlistName, watchlistType } from '$lib/server/media-state';
import { findTitleByName, getReviewRecordMetadata } from '$lib/tmdb.server';
import {
	existingStateFrom,
	ownLists,
	pickImportLists,
	type FilmValue,
	type RepoRecord,
	type StoredList
} from './existing';
import type { LetterboxdFilm } from './export';
import { filmKey } from './export';
import type { ImportLedger, Receipt } from './ledger.server';
import type {
	ExistingState,
	FilmMatch,
	ImportItem,
	ImportListRecord,
	ImportListRef,
	ImportRatingUpdate,
	ImportReplaced
} from './plan';
import { FAVORITES_LIST } from './plan';
import { itemFingerprint, reviewFingerprint } from './keys';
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
	type RecordMetadata
} from './records';

export { existingStateFrom, pickImportLists } from './existing';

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
				...(found.exact ? {} : { doubtful: true as const }),
				...(found.seen?.length ? { seen: found.seen } : {})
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

/**
 * What the person already has on their PDS (the source of truth), so the
 * import skips reviews for the same film and date and films already listed.
 */
export async function loadExistingState(
	client: Client,
	did: Did,
	ledger: ImportLedger
): Promise<ExistingState> {
	const [reviews, lists, items, imported] = await Promise.all([
		listRepoRecords(client, did, REVIEW_COLLECTION),
		listRepoRecords(client, did, LIST_COLLECTION),
		listRepoRecords(client, did, LIST_ITEM_COLLECTION),
		ledger.load(did)
	]);
	const own = ownLists(lists, did);
	const confirmed = [...imported.values()].filter((row) => !row.pendingId).map((row) => row.rkey);
	return existingStateFrom(did, { reviews, lists, items }, own, confirmed, imported);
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
async function withoutMissingItems(
	client: Client,
	did: Did,
	listUri: string,
	uris: string[],
	recheck: ReadonlySet<string>
) {
	const indexed = new Set((await indexedListItems(did, listUri)).map((item) => item.uri));
	const unknown = uris.filter((uri) => {
		if ((indexed.has(uri) && !recheck.has(uri)) || !isCanonicalResourceUri(uri)) return false;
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
		if (!response.ok) {
			if (response.status === 400 && response.data.error === 'RecordNotFound') missing.add(uri);
			else
				throw new RateLimitedOr(response.status, response.headers, 'Could not verify a list item');
		}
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
		// Order updates can run in a later batch without the item parent checks.
		// A missing swapRecord would turn putRecord into an unconditional write.
		if (
			!isCid(cid) ||
			value.$type !== LIST_COLLECTION ||
			(value.listType || 'default') !== (item.list.listType || 'default')
		)
			throw new ImportError('The destination list changed', 409);
		const current = Array.isArray(value.itemOrder)
			? value.itemOrder.filter((entry): entry is string => typeof entry === 'string')
			: [];
		const candidates = item.itemOrder.flatMap((entry) =>
			orderedFilm(entry) ? [orderedUri(did, item.list, entry)] : []
		);
		const present = new Set(
			await withoutMissingItems(
				client,
				did,
				uri,
				[...new Set([...current, ...candidates])],
				new Set([...replacing.keys(), ...replacing.values()])
			)
		);
		const swapped = current.map((entry) => {
			const next = replacing.get(entry);
			return next && !present.has(entry) && present.has(next) ? next : entry;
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

/** A record on the PDS; null when it doesn't exist. Rate limits and server errors throw. */
async function getOwnRecord(client: Client, did: Did, collection: Nsid, rkey: string) {
	const response = await client.get('com.atproto.repo.getRecord', {
		params: { repo: did, collection, rkey }
	});
	if (response.ok) {
		return {
			cid: response.data.cid as string | undefined,
			value: response.data.value as Record<string, unknown>
		};
	}
	if (response.status === 400 && response.data.error === 'RecordNotFound') return null;
	throw new RateLimitedOr(response.status, response.headers, 'Could not load a record');
}

function fingerprintOf(collection: 'review' | 'listItem', value: Record<string, unknown>) {
	return collection === 'review' ? reviewFingerprint(value) : itemFingerprint(value);
}

/** A client-provided fingerprint is not proof of ownership or of an unchanged record. */
async function verifiedRecord(
	client: Client,
	did: Did,
	receipt: Receipt | undefined,
	item: ImportReplaced | ImportRatingUpdate
) {
	const kind = 'collection' in item ? item.collection : 'review';
	const collection = COLLECTIONS[kind];
	if (!receipt?.cid || receipt.collection !== collection) return;
	const found = await getOwnRecord(client, did, collection, item.rkey);
	if (found?.cid !== receipt.cid) return;
	const value = found.value as FilmValue;
	if (
		value.creativeWorkType !== (item.creativeWorkType ?? 'movie') ||
		value.identifiers?.tmdbId !== String(item.tmdbId) ||
		fingerprintOf(kind, found.value) !== item.fingerprint
	)
		return;
	return found.value;
}

/** Which of these records exist, as `collection/rkey`. */
async function existingRecords(
	client: Client,
	did: Did,
	writes: { collection: Nsid; rkey: string }[]
) {
	const found = await mapLimit(writes, MATCH_CONCURRENCY, async (write) =>
		(await getOwnRecord(client, did, write.collection, write.rkey))
			? `${write.collection}/${write.rkey}`
			: null
	);
	return new Set(found.filter((key) => key !== null));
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
	ledger: ImportLedger
) {
	const orderUpdates: ImportListRecord[] = [];
	for (const item of items) {
		if ('list' in item && item.list.uri && !ownListUri(item.list.uri, did)) {
			throw new ImportError('You can only add to your own lists', 403);
		}
	}
	// A stale browser checkpoint must not recreate a removed record. Read
	// history before even creating a supporting list. Legacy keys are skip-only.
	// At most two keys per item plus one source, within D1's binding limit.
	const keys = items.flatMap((item) => {
		if (item.kind === 'rating') return [item.rkey];
		const key = importRkey(item);
		if ('replaces' in item && item.replaces) return [key, item.replaces.rkey];
		if (item.kind === 'listItem' && !item.list.uri)
			return [key, importRkey({ kind: 'list', list: item.list })];
		return [key];
	});
	const sources = items.flatMap((item) => (item.source ? [item.source] : []));
	const history = await ledger.load(did, keys, sources);
	const pendingSources = new Set(
		[...history.values()].filter((row) => row.pendingId).map((row) => row.source)
	);
	const sourceOwners = new Map(
		[...history.values()].flatMap((row) => (row.source ? [[row.source, row.rkey] as const] : []))
	);
	const originalCount = items.length;
	const leftOut: string[] = [];
	const seenSources = new Set<string>();
	const seenKeys = new Set<string>();
	items = items.filter((item) => {
		const rkey = item.kind === 'rating' ? item.rkey : importRkey(item);
		// Pending means unknown, even at the original repo head. A late response
		// may still arrive. Never take over, release or submit it again.
		if (
			history.get(rkey)?.pendingId ||
			(item.kind === 'listItem' &&
				!item.list.uri &&
				history.get(importRkey({ kind: 'list', list: item.list }))?.pendingId) ||
			(item.source && (pendingSources.has(item.source) || seenSources.has(item.source))) ||
			seenKeys.has(rkey)
		) {
			leftOut.push(item.kind === 'list' ? item.list.name : item.title);
			return false;
		}
		seenKeys.add(rkey);
		if (item.source) seenSources.add(item.source);
		if (item.kind === 'rating' || (item.kind === 'list' && item.list.uri)) return true;
		const owner = item.source && sourceOwners.get(item.source);
		if (owner && owner !== rkey && (!('replaces' in item) || item.replaces?.rkey !== owner))
			return false;
		return !history.has(rkey);
	});
	let skipped = originalCount - items.length;
	const hasFavorites = items.some(
		(item) => 'list' in item && item.list.listType === FAVORITES_LIST.listType
	);
	const needsLists =
		hasFavorites || items.some((item) => ['watched', 'watchlist', 'liked'].includes(item.kind));
	const own = needsLists ? ownLists(await listRepoRecords(client, did, LIST_COLLECTION), did) : [];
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

	type Write = {
		$type: 'com.atproto.repo.applyWrites#create';
		collection: Nsid;
		rkey: string;
		value: Record<string, unknown>;
	};
	const create = (collection: Nsid, rkey: string, value: Record<string, unknown>): Write => ({
		$type: 'com.atproto.repo.applyWrites#create',
		collection,
		rkey,
		value
	});

	const sourceOf = new Map<Write, string | undefined>();
	const replacements = new Map<Write, ImportReplaced>();
	const ratings: ImportRatingUpdate[] = [];
	const writes: Write[] = [];
	const add = (write: Write, item: ImportItem) => {
		writes.push(write);
		sourceOf.set(write, item.source);
		if ('replaces' in item && item.replaces) replacements.set(write, item.replaces);
	};
	for (const item of items) {
		if (item.kind === 'rating') {
			ratings.push(item);
			continue;
		}
		if (item.kind === 'list') {
			if (!item.list.uri) {
				add(
					create(
						LIST_COLLECTION,
						importRkey({ kind: 'list', list: item.list }),
						buildImportList(item, did)
					),
					item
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
			add(create(REVIEW_COLLECTION, importRkey(item), buildImportReview(item, meta)), item);
		} else if (item.kind === 'listItem') {
			add(
				create(
					LIST_ITEM_COLLECTION,
					importRkey({ ...item, kind: 'listItem' }),
					buildImportListEntry(item, did, meta)
				),
				item
			);
		} else {
			const key: keyof TargetLists =
				item.kind === 'liked' ? 'liked' : `${item.kind}:${typeOf(item)}`;
			const list = lists[key];
			if (!list) continue;
			add(
				create(LIST_ITEM_COLLECTION, importRkey(item), buildImportListItem(item, list, meta)),
				item
			);
		}
	}

	const key = (write: { collection: Nsid; rkey: string }) => `${write.collection}/${write.rkey}`;
	let written = 0;
	let updated = 0;
	if (writes.length || ratings.length) {
		// One repo CAS covers absence, old revisions, and the replacement itself.
		// Never delete on the strength of finding an existing destination key.
		const latest = await client.get('com.atproto.sync.getLatestCommit', { params: { did } });
		if (!latest.ok)
			throw new RateLimitedOr(latest.status, latest.headers, 'Could not verify your library');
		const head = latest.data.cid;
		if (!isCid(head)) throw new ImportError('Invalid library revision');
		const existing = await existingRecords(client, did, writes);
		const already = writes.filter((write) => existing.has(key(write)));
		await ledger.add(
			did,
			already.map((write) => write.rkey)
		);
		skipped += already.length;
		const creates: Write[] = [];
		const deletes: {
			$type: 'com.atproto.repo.applyWrites#delete';
			collection: Nsid;
			rkey: string;
		}[] = [];
		const updates: {
			$type: 'com.atproto.repo.applyWrites#update';
			collection: Nsid;
			rkey: string;
			value: Record<string, unknown>;
		}[] = [];
		for (const write of writes) {
			if (existing.has(key(write))) continue;
			const old = replacements.get(write);
			if (old) {
				const source = sourceOf.get(write);
				const original = history.get(old.rkey);
				if (
					!source ||
					source.includes('~') ||
					source !== original?.source ||
					!(await verifiedRecord(client, did, original, old))
				) {
					skipped++;
					continue;
				}
				deletes.push({
					$type: 'com.atproto.repo.applyWrites#delete',
					collection: COLLECTIONS[old.collection],
					rkey: old.rkey
				});
			}
			creates.push(write);
		}
		for (const item of ratings) {
			const receipt = history.get(item.rkey);
			const value =
				item.source &&
				!item.source.includes('~') &&
				item.source === receipt?.source &&
				(await verifiedRecord(client, did, receipt, item));
			if (value)
				updates.push({
					$type: 'com.atproto.repo.applyWrites#update',
					collection: REVIEW_COLLECTION,
					rkey: item.rkey,
					value: { ...value, rating: item.rating }
				});
			else skipped++;
		}
		const changes = [...creates, ...updates, ...deletes];
		if (changes.length) {
			// Check each parent against the PDS under the same CAS, not an earlier
			// list selection or the potentially lagging index.
			const newLists = new Set(
				creates.filter((w) => w.collection === LIST_COLLECTION).map((w) => `at://${did}/${key(w)}`)
			);
			const parents = new Map(
				creates.flatMap((w) =>
					w.collection === LIST_ITEM_COLLECTION
						? [[String(w.value.listUri), w.value.listType] as const]
						: []
				)
			);
			await mapLimit([...parents], MATCH_CONCURRENCY, async ([uri, type]) => {
				if (newLists.has(uri)) return;
				if (!ownListUri(uri, did)) throw new ImportError('Invalid destination list', 409);
				const { rkey } = parseCanonicalResourceUri(uri as CanonicalResourceUri);
				const parent = await getOwnRecord(client, did, LIST_COLLECTION, rkey);
				if (
					!parent?.cid ||
					parent.value.$type !== LIST_COLLECTION ||
					(parent.value.listType || 'default') !== (type || 'default')
				)
					throw new ImportError('The destination list changed', 409);
			});
			const attempt = await ledger.reserve(
				did,
				head,
				creates.map((write) => ({
					rkey: write.rkey,
					collection: write.collection,
					source: sourceOf.get(write),
					replaces: replacements.get(write)?.rkey
				}))
			);
			const response = await client.post('com.atproto.repo.applyWrites', {
				input: { repo: did, swapCommit: head, writes: changes }
			});
			if (!response.ok) {
				// Explicit request, authentication, size or rate refusals. A timeout,
				// transport failure or 5xx can follow a commit and stays pending.
				if ([400, 401, 403, 413, 429].includes(response.status)) await ledger.release(did, attempt);
				throw new RateLimitedOr(response.status, response.headers, 'Could not save this batch');
			}
			const { results, commit } = response.data;
			if (
				(commit && (!isCid(commit.cid) || commit.cid === head)) ||
				results?.length !== changes.length
			)
				throw new ImportError('Unconfirmed import');
			const saved = changes.flatMap((write, index) => {
				const result = results[index];
				if (result.$type !== `${write.$type}Result`)
					throw new ImportError('Unexpected import result');
				if (!('value' in write)) return [];
				const { collection, rkey } = write;
				if (
					!('uri' in result) ||
					result.uri !== `at://${did}/${collection}/${rkey}` ||
					!isCid(result.cid)
				)
					throw new ImportError('Unexpected import revision');
				return [
					{
						collection,
						rkey,
						cid: result.cid,
						previous: history.get(rkey)?.cid ?? undefined,
						source: sourceOf.get(creates[index]),
						replaces: replacements.get(creates[index])?.rkey
					}
				];
			});
			await ledger.confirm(did, attempt, saved);
			await notifyIndex(changes.map((write) => `at://${did}/${key(write)}`));
			written = creates.filter((write) => write.collection !== LIST_COLLECTION).length;
			updated = updates.length;
		}
	}
	for (const item of orderUpdates) await updateListOrder(client, did, item);
	return { written, updated, skipped, failed: failed.length, leftOut };
}
