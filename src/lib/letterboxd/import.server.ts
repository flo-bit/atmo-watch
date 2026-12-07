import type { Client } from '@atcute/client';
import { isCanonicalResourceUri, parseCanonicalResourceUri } from '@atcute/lexicons';
import type { CanonicalResourceUri, Did, Nsid, ResourceUri } from '@atcute/lexicons';
import { createTID } from '@svelte-atproto/oauth/helper';
import { contrail } from '$lib/contrail-client.server';
import { posterUrl } from '$lib/images';
import { pickFavoritesList } from '$lib/favorites';
import { isLikedList, LIKED_LIST_NAME, LIKED_LIST_TYPE } from '$lib/liked';
import { defaultWatchedListName, isWatchedList, isWatchlist } from '$lib/lists.server';
import { findMovieByTitle, getReviewRecordMetadata } from '$lib/tmdb.server';
import type { LetterboxdFilm } from './export';
import { filmKey } from './export';
import type { ExistingList, ExistingState, FilmMatch, ImportItem } from './plan';
import { reviewKey } from './plan';
import { LIST_COLLECTION, LIST_ITEM_COLLECTION, REVIEW_COLLECTION } from '$lib/server/log-records';
import {
	buildImportList,
	buildImportListEntry,
	buildImportListFields,
	buildImportListItem,
	buildImportReview,
	importRkey,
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

/** Matches Letterboxd films to TMDB movies. A failed lookup counts as no match. */
export async function matchFilms(films: LetterboxdFilm[]) {
	const results = await mapLimit(films, MATCH_CONCURRENCY, async (film) => {
		try {
			const movie = await findMovieByTitle(film.name, film.year);
			if (!movie) return [filmKey(film), null] as const;
			const poster = posterUrl(movie.poster, 'w500');
			const match: FilmMatch = {
				tmdbId: movie.tmdbId,
				title: movie.title,
				...(poster ? { posterUrl: poster } : {})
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

/** The movie watched list and watchlist the import adds to, preferring typed ones. */
export function pickImportLists(lists: StoredList[]) {
	const watched = lists.filter((list) => isWatchedList(list, 'movie'));
	const watchlists = lists.filter(
		(list) => isWatchlist(list) && list.listType !== 'tv_show_watchlist'
	);
	return {
		watched:
			watched.find((list) => list.listType === 'watched') ??
			watched.find((list) => list.name === defaultWatchedListName('movie')),
		watchlist:
			watchlists.find((list) => list.listType === 'movie_watchlist') ??
			watchlists.find((list) => list.listType === 'watchlist') ??
			watchlists[0],
		liked: lists.find(isLikedList),
		allWatched: watched,
		allWatchlists: watchlists
	};
}

/**
 * What the person already has on their PDS (the source of truth), so the
 * import skips reviews for the same film and date and films already listed.
 */
export async function loadExistingState(client: Client, did: Did): Promise<ExistingState> {
	const [reviews, lists, items] = await Promise.all([
		listRepoRecords(client, did, REVIEW_COLLECTION),
		listRepoRecords(client, did, LIST_COLLECTION),
		listRepoRecords(client, did, LIST_ITEM_COLLECTION)
	]);
	const own = ownLists(lists, did);
	const picked = pickImportLists(own);
	const watchedUris = new Set(picked.allWatched.map((list) => list.uri as string));
	const watchlistUris = new Set(picked.allWatchlists.map((list) => list.uri as string));
	const likedUris = new Set(own.filter(isLikedList).map((list) => list.uri as string));
	// Imported lists match the favourites list (the one the profile shows), or
	// a list without a type by name.
	const favoritesUri = pickFavoritesList(own.map((list) => ({ ...list, value: list })))?.uri;
	const named = new Map<string, ExistingList>(
		own
			.filter((list) => !list.listType || list.uri === favoritesUri)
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

	const state: ExistingState = { reviews: [], watched: [], watchlist: [], liked: [] };
	for (const record of reviews) {
		const value = record.value as {
			creativeWorkType?: unknown;
			identifiers?: { tmdbId?: unknown };
			createdAt?: unknown;
		};
		const tmdbId = value.identifiers?.tmdbId;
		if (value.creativeWorkType !== 'movie' || typeof tmdbId !== 'string') continue;
		if (typeof value.createdAt !== 'string') continue;
		state.reviews.push(reviewKey(tmdbId, value.createdAt));
	}
	for (const record of items) {
		const value = record.value as {
			listUri?: unknown;
			creativeWorkType?: unknown;
			identifiers?: { tmdbId?: unknown };
		};
		const tmdbId = value.identifiers?.tmdbId;
		if (typeof value.listUri !== 'string') continue;
		if (value.listUri === favoritesUri && value.creativeWorkType !== 'movie') {
			// A show in the favourites still means they have favourites.
			named.get(favoritesUri)!.items[`${String(value.creativeWorkType)}:${String(tmdbId)}`] =
				record.uri;
		}
		if (value.creativeWorkType !== 'movie' || typeof tmdbId !== 'string') continue;
		if (watchedUris.has(value.listUri)) state.watched.push(tmdbId);
		if (watchlistUris.has(value.listUri)) state.watchlist.push(tmdbId);
		if (likedUris.has(value.listUri)) state.liked!.push(tmdbId);
		const list = named.get(value.listUri);
		if (list && !list.items[tmdbId]) list.items[tmdbId] = record.uri;
	}
	state.lists = [...named.values()];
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

async function ensureLists(client: Client, did: Did, items: ImportItem[]) {
	const needs = (kind: ImportItem['kind']) => items.some((item) => item.kind === kind);
	const needsWatched = needs('watched');
	const needsWatchlist = needs('watchlist');
	const needsLiked = needs('liked');
	if (!needsWatched && !needsWatchlist && !needsLiked) return {};

	const picked = pickImportLists(
		ownLists(await listRepoRecords(client, did, LIST_COLLECTION), did)
	);
	return {
		watched: needsWatched
			? (picked.watched ??
				(await createList(client, did, defaultWatchedListName('movie'), 'watched')))
			: undefined,
		watchlist: needsWatchlist
			? (picked.watchlist ?? (await createList(client, did, 'Watchlist', 'movie_watchlist')))
			: undefined,
		liked: needsLiked
			? (picked.liked ?? (await createList(client, did, LIKED_LIST_NAME, LIKED_LIST_TYPE)))
			: undefined
	};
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

async function loadRecordValue(client: Client, did: Did, uri: string) {
	const { rkey } = parseCanonicalResourceUri(uri as CanonicalResourceUri);
	const response = await client.get('com.atproto.repo.getRecord', {
		params: { repo: did, collection: LIST_COLLECTION, rkey }
	});
	if (!response.ok) throw new ImportError('Could not load a list', response.status);
	return { rkey, value: response.data.value as Record<string, unknown> };
}

function loadMetadata(tmdbId: number): Promise<RecordMetadata> {
	return getReviewRecordMetadata(tmdbId, 'movie');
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

export async function writeImportBatch(client: Client, did: Did, items: ImportItem[]) {
	for (const item of items) {
		if ('list' in item && item.list.uri && !ownListUri(item.list.uri, did)) {
			throw new ImportError('You can only add to your own lists', 403);
		}
	}
	const lists = await ensureLists(client, did, items);
	const metadata = new Map<number, RecordMetadata>();
	const failed: number[] = [];
	const films = items.flatMap((item) => (item.kind === 'list' ? [] : [item.tmdbId]));
	await mapLimit([...new Set(films)], MATCH_CONCURRENCY, async (id) => {
		try {
			metadata.set(id, await loadMetadata(id));
		} catch (cause) {
			console.error('Could not load movie metadata for import', cause);
			failed.push(id);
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
				$type: 'com.atproto.repo.applyWrites#update';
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

	const writes: Write[] = [];
	for (const item of items) {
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
			// An existing list: keep everything, set the new order.
			const { rkey, value } = await loadRecordValue(client, did, item.list.uri);
			writes.push({
				$type: 'com.atproto.repo.applyWrites#update',
				collection: LIST_COLLECTION,
				rkey,
				value: { ...value, ...buildImportListFields(item, did) }
			});
			continue;
		}
		const meta = metadata.get(item.tmdbId);
		if (!meta) continue;
		if (item.kind === 'review') {
			writes.push(create(REVIEW_COLLECTION, importRkey(item), buildImportReview(item, meta)));
		} else if (item.kind === 'listItem') {
			writes.push(
				create(
					LIST_ITEM_COLLECTION,
					importRkey({ kind: 'listItem', list: item.list, tmdbId: item.tmdbId }),
					buildImportListEntry(item, did, meta)
				)
			);
		} else {
			const list = lists[item.kind];
			if (!list) continue;
			writes.push(
				create(LIST_ITEM_COLLECTION, importRkey(item), buildImportListItem(item, list, meta))
			);
		}
	}

	let pending = writes;
	let skipped = 0;
	for (let attempt = 0; pending.length > 0; attempt++) {
		const response = await client.post('com.atproto.repo.applyWrites', {
			input: { repo: did, writes: pending }
		});
		if (response.ok) {
			const uris = (response.data.results ?? []).flatMap((result) =>
				'uri' in result && typeof result.uri === 'string' ? [result.uri] : []
			);
			await notifyIndex(uris);
			break;
		}
		if (response.status === 429 || attempt > 0) {
			throw new RateLimitedOr(response.status, response.headers, 'Could not save this batch');
		}
		// A previous attempt may have landed: drop records that already exist and retry once.
		const creates = pending.filter(
			(write) => write.$type === 'com.atproto.repo.applyWrites#create'
		);
		const existing = await existingRkeys(client, did, creates);
		if (existing.size === 0) {
			throw new RateLimitedOr(response.status, response.headers, 'Could not save this batch');
		}
		skipped += existing.size;
		pending = pending.filter(
			(write) => write.$type !== 'com.atproto.repo.applyWrites#create' || !existing.has(write.rkey)
		);
	}

	// Lists themselves are not counted as imported entries.
	const written = pending.filter((write) => write.collection !== LIST_COLLECTION).length;
	return { written, skipped, failed: failed.length };
}
