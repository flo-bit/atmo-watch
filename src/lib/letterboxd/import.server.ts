import type { Client } from '@atcute/client';
import { isCanonicalResourceUri, parseCanonicalResourceUri } from '@atcute/lexicons';
import type { Did, Nsid, ResourceUri } from '@atcute/lexicons';
import { createTID } from '@svelte-atproto/oauth/helper';
import { contrail } from '$lib/contrail-client.server';
import { backdropUrl, posterUrl } from '$lib/images';
import { defaultWatchedListName, isWatchedList, isWatchlist } from '$lib/lists.server';
import { findMovieByTitle, getReviewRecordMetadata } from '$lib/tmdb.server';
import type { LetterboxdFilm } from './export';
import { filmKey } from './export';
import type { ExistingState, FilmMatch, ImportItem } from './plan';
import { reviewKey } from './plan';
import {
	buildListItemRecord,
	buildReviewRecord,
	importRkey,
	LIST_COLLECTION,
	LIST_ITEM_COLLECTION,
	REVIEW_COLLECTION,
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
type StoredList = ImportList & { name: string };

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
		return [
			{
				uri: record.uri,
				name: value.name.trim(),
				...(typeof value.listType === 'string' && value.listType
					? { listType: value.listType }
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
	const picked = pickImportLists(ownLists(lists, did));
	const watchedUris = new Set(picked.allWatched.map((list) => list.uri as string));
	const watchlistUris = new Set(picked.allWatchlists.map((list) => list.uri as string));

	const state: ExistingState = { reviews: [], watched: [], watchlist: [] };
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
		if (value.creativeWorkType !== 'movie' || typeof tmdbId !== 'string') continue;
		if (typeof value.listUri !== 'string') continue;
		if (watchedUris.has(value.listUri)) state.watched.push(tmdbId);
		if (watchlistUris.has(value.listUri)) state.watchlist.push(tmdbId);
	}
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
	const needsWatched = items.some((item) => item.kind === 'watched');
	const needsWatchlist = items.some((item) => item.kind === 'watchlist');
	if (!needsWatched && !needsWatchlist) return {};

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

async function loadMetadata(tmdbId: number): Promise<RecordMetadata> {
	const metadata = await getReviewRecordMetadata(tmdbId, 'movie');
	return {
		title: metadata.title,
		genres: metadata.genres,
		imdbId: metadata.imdbId,
		backdropUrl: backdropUrl(metadata.backdrop, 'original'),
		releaseDate: metadata.releaseDate,
		mainCredit: metadata.mainCredit,
		mainCreditRole: metadata.mainCreditRole
	};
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
export async function writeImportBatch(client: Client, did: Did, items: ImportItem[]) {
	const lists = await ensureLists(client, did, items);
	const metadata = new Map<number, RecordMetadata>();
	const failed: number[] = [];
	await mapLimit([...new Set(items.map((item) => item.tmdbId))], MATCH_CONCURRENCY, async (id) => {
		try {
			metadata.set(id, await loadMetadata(id));
		} catch (cause) {
			console.error('Could not load movie metadata for import', cause);
			failed.push(id);
		}
	});

	type CreateWrite = {
		$type: 'com.atproto.repo.applyWrites#create';
		collection: Nsid;
		rkey: string;
		value: Record<string, unknown>;
	};
	let writes = items.flatMap((item): CreateWrite[] => {
		const meta = metadata.get(item.tmdbId);
		if (!meta) return [];
		if (item.kind === 'review') {
			return [
				{
					$type: 'com.atproto.repo.applyWrites#create',
					collection: REVIEW_COLLECTION,
					rkey: importRkey(item),
					value: buildReviewRecord(item, meta)
				}
			];
		}
		const list = item.kind === 'watched' ? lists.watched : lists.watchlist;
		if (!list) return [];
		return [
			{
				$type: 'com.atproto.repo.applyWrites#create',
				collection: LIST_ITEM_COLLECTION,
				rkey: importRkey(item),
				value: buildListItemRecord(item, list, meta)
			}
		];
	});

	let skipped = 0;
	for (let attempt = 0; writes.length > 0; attempt++) {
		const response = await client.post('com.atproto.repo.applyWrites', {
			input: { repo: did, writes }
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
		const existing = await existingRkeys(client, did, writes);
		if (existing.size === 0) {
			throw new RateLimitedOr(response.status, response.headers, 'Could not save this batch');
		}
		skipped += existing.size;
		writes = writes.filter((write) => !existing.has(write.rkey));
	}

	return { written: writes.length, skipped, failed: failed.length };
}
