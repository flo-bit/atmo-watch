import {
	defaultWatchedListName,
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

import { LIST_COLLECTION, LIST_ITEM_COLLECTION, REVIEW_COLLECTION } from '$lib/server/log-records';
import { defaultWatchlistName, watchlistType } from '$lib/server/media-state';
import { findTitleByName, getReviewRecordMetadata } from '$lib/tmdb.server';
import {
	existingStateFrom,
	ownLists,
	pickImportLists,
	type RepoRecord,
	type StoredList
} from './existing';
import { filmKey, type LetterboxdFilm } from './export';
import type { FilmMatch, ImportItem, ImportListItem } from './plan';
import {
	buildImportList,
	buildImportListEntry,
	buildImportListItem,
	buildImportReview,
	importListUri,
	importListItemUri,
	importRkey,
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
		if (!response.ok)
			throw new RateLimitedOr(response.status, response.headers, 'Could not load your records');
		records.push(...response.data.records);
		cursor = response.data.cursor;
	} while (cursor);
	return records;
}

async function repoHead(client: Client, did: Did) {
	const latest = await client.get('com.atproto.sync.getLatestCommit', { params: { did } });
	if (!latest.ok)
		throw new RateLimitedOr(latest.status, latest.headers, 'Could not verify your library');
	if (!isCid(latest.data.cid)) throw new ImportError('Invalid library revision');
	return latest.data.cid;
}

function libraryChanged() {
	return new ImportError('Your library changed. Preview the export again.', 409);
}

/** A single PDS snapshot for the preview. No index or import history. */
export async function loadExistingState(client: Client, did: Did) {
	const head = await repoHead(client, did);
	const [reviews, lists, items] = await Promise.all([
		listRepoRecords(client, did, REVIEW_COLLECTION),
		listRepoRecords(client, did, LIST_COLLECTION),
		listRepoRecords(client, did, LIST_ITEM_COLLECTION)
	]);
	if (head !== (await repoHead(client, did))) throw libraryChanged();
	return { head, ...existingStateFrom({ reviews, lists, items }, ownLists(lists, did)) };
}

function typeOf(item: { creativeWorkType?: 'tv_show' }): SupportedCreativeWorkType {
	return item.creativeWorkType ?? 'movie';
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

function loadMetadata(key: string): Promise<RecordMetadata> {
	const [type, id] = key.split(':') as [SupportedCreativeWorkType, string];
	return getReviewRecordMetadata(Number(id), type);
}

function metadataKey(item: { tmdbId: number; creativeWorkType?: 'tv_show' }) {
	return `${typeOf(item)}:${item.tmdbId}`;
}

/** A record on the PDS; null when it doesn't exist. Rate limits and server errors throw. */
async function getOwnRecord(client: Client, did: Did, collection: Nsid, rkey: string) {
	const response = await client.get('com.atproto.repo.getRecord', {
		params: { repo: did, collection, rkey }
	});
	if (response.ok) {
		if (
			response.data.uri !== `at://${did}/${collection}/${rkey}` ||
			!isCid(response.data.cid) ||
			!response.data.value ||
			typeof response.data.value !== 'object'
		)
			throw new ImportError('Invalid record response');
		return response.data.value as Record<string, unknown>;
	}
	if (
		(response.status === 400 || response.status === 404) &&
		response.data?.error === 'RecordNotFound'
	)
		return null;
	throw new RateLimitedOr(response.status, response.headers, 'Could not load a record');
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

type Write = {
	$type: 'com.atproto.repo.applyWrites#create' | 'com.atproto.repo.applyWrites#update';
	collection: Nsid;
	rkey: string;
	value: Record<string, unknown>;
};

/** Each batch must follow the preview or our own last commit. Even if a response
 * gets lost, a fresh preview and the original request cannot both win the CAS. */
export async function writeImportBatch(
	client: Client,
	did: Did,
	items: ImportItem[],
	head: string
) {
	if (!isCid(head) || head !== (await repoHead(client, did))) throw libraryChanged();
	const writes: Write[] = [];
	const create = (collection: Nsid, rkey: string, value: Record<string, unknown>) => {
		writes.push({ $type: 'com.atproto.repo.applyWrites#create', collection, rkey, value });
	};

	// Resolve supporting lists from the PDS and create missing ones in the same
	// commit as their first entries. Another tab cannot create a competing list.
	const needsLists = items.some((item) => ['watched', 'watchlist', 'liked'].includes(item.kind));
	const own = needsLists ? ownLists(await listRepoRecords(client, did, LIST_COLLECTION), did) : [];
	function target(item: ImportListItem): StoredList {
		const type = typeOf(item);
		const found = pickImportLists(own, type)[item.kind];
		if (found) return found;
		const [name, listType] =
			item.kind === 'watched'
				? [defaultWatchedListName(type), 'watched']
				: item.kind === 'watchlist'
					? [defaultWatchlistName(type), watchlistType(type)]
					: [LIKED_LIST_NAME, LIKED_LIST_TYPE];
		const rkey = createTID();
		const uri: CanonicalResourceUri = `at://${did}/${LIST_COLLECTION}/${rkey}`;
		const list = { uri, name, listType };
		own.push(list);
		create(LIST_COLLECTION, rkey, {
			$type: LIST_COLLECTION,
			name,
			listType,
			createdAt: new Date().toISOString(),
			ordered: false,
			tags: []
		});
		return list;
	}

	const metadata = new Map<string, RecordMetadata>();
	const films = items.flatMap((item) => (item.kind === 'list' ? [] : [metadataKey(item)]));
	await mapLimit([...new Set(films)], MATCH_CONCURRENCY, async (key) => {
		try {
			metadata.set(key, await loadMetadata(key));
		} catch (cause) {
			console.error('Could not load metadata for import', cause);
		}
	});

	const lists = new Map<string, Record<string, unknown>>();
	const additions = new Map<
		CanonicalResourceUri,
		{ listType?: string; keepUnordered?: boolean; uris: string[] }
	>();
	let failed = 0;
	let written = 0;
	for (const item of items) {
		const rkey = importRkey(item);
		if (item.kind === 'list') {
			if (item.list.uri) throw libraryChanged();
			const value = buildImportList(item);
			lists.set(rkey, value);
			create(LIST_COLLECTION, rkey, value);
			continue;
		}
		const meta = metadata.get(metadataKey(item));
		if (!meta) {
			failed++;
			continue;
		}
		if (item.kind === 'review') create(REVIEW_COLLECTION, rkey, buildImportReview(item, meta));
		else if (item.kind === 'listItem') {
			const uri = importListUri(did, item.list);
			if (!isCanonicalResourceUri(uri)) throw new ImportError('Invalid list', 400);
			const { repo, collection } = parseCanonicalResourceUri(uri);
			if (repo !== did || collection !== LIST_COLLECTION)
				throw new ImportError('You can only add to your own lists', 403);
			const group = additions.get(uri) ?? {
				listType: item.list.listType,
				keepUnordered: item.list.keepUnordered,
				uris: []
			};
			group.uris.push(importListItemUri(did, item));
			additions.set(uri, group);
			create(LIST_ITEM_COLLECTION, rkey, buildImportListEntry(item, did, meta));
		} else create(LIST_ITEM_COLLECTION, rkey, buildImportListItem(item, target(item), meta));
		written++;
	}

	// Append only entries actually written in this batch. Never replace a
	// person's order, remove existing entries or leave dangling future URIs.
	for (const [uri, { listType, keepUnordered, uris }] of additions) {
		const { rkey } = parseCanonicalResourceUri(uri);
		const fresh = lists.get(rkey);
		if (fresh) {
			if (!keepUnordered) fresh.itemOrder = uris;
			continue;
		}
		const value = await getOwnRecord(client, did, LIST_COLLECTION, rkey);
		if (
			!value ||
			value.$type !== LIST_COLLECTION ||
			(value.listType || 'default') !== (listType || 'default')
		)
			throw libraryChanged();
		if (
			keepUnordered ||
			value.ordered === false ||
			(value.ordered !== true && !Array.isArray(value.itemOrder))
		)
			continue;
		if (value.itemOrder !== undefined && !Array.isArray(value.itemOrder)) throw libraryChanged();
		const order = Array.isArray(value.itemOrder) ? value.itemOrder : [];
		const itemOrder = [...order, ...uris.filter((uri) => !order.includes(uri))];
		if (itemOrder.length !== order.length)
			writes.push({
				$type: 'com.atproto.repo.applyWrites#update',
				collection: LIST_COLLECTION,
				rkey,
				value: { ...value, itemOrder }
			});
	}

	if (!writes.length) return { head, written, failed };
	// Never rely on create behaving like an insert on every PDS. All absence
	// checks and any list-order updates are fenced by the same swapCommit.
	await mapLimit(writes, MATCH_CONCURRENCY, async (write) => {
		if (
			write.$type === 'com.atproto.repo.applyWrites#create' &&
			(await getOwnRecord(client, did, write.collection, write.rkey))
		)
			throw libraryChanged();
	});
	const response = await client.post('com.atproto.repo.applyWrites', {
		input: { repo: did, swapCommit: head, writes }
	});
	if (!response.ok) {
		if (response.data?.error === 'InvalidSwap') throw libraryChanged();
		throw new RateLimitedOr(response.status, response.headers, 'Could not save this batch');
	}
	await notifyIndex(writes.map(({ collection, rkey }) => `at://${did}/${collection}/${rkey}`));
	const next = response.data.commit?.cid;
	if (!next || !isCid(next) || next === head)
		throw new ImportError('Could not confirm the new revision. Preview the export again.');
	return { head: next, written, failed };
}
