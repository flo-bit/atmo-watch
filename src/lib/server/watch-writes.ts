import type { Client } from '@atcute/client';
import {
	isCanonicalResourceUri,
	isCid,
	isTid,
	parseCanonicalResourceUri,
	type Did,
	type ResourceUri
} from '@atcute/lexicons/syntax';
import { is } from '@atcute/lexicons/validations';
import {
	LIST_COLLECTION,
	LIST_ITEM_COLLECTION,
	REVIEW_COLLECTION,
	mediaIdentityOf,
	pickFavoritesList,
	type LogMedia,
	type PopfeedList,
	type PopfeedListItem,
	type PopfeedReview,
	type WatchRecord
} from '@atmo-dev/kit/watch-data';
import { error, isHttpError } from '@sveltejs/kit';
import { createTID } from '@svelte-atproto/oauth/helper';
import { contrail } from '$lib/contrail-client.server';
import { mainSchema as list } from '$lib/contrail/types/types/social/popfeed/feed/list';
import { mainSchema as item } from '$lib/contrail/types/types/social/popfeed/feed/listItem';
import { mainSchema as review } from '$lib/contrail/types/types/social/popfeed/feed/review';

const schemas = {
	[LIST_COLLECTION]: list,
	[LIST_ITEM_COLLECTION]: item,
	[REVIEW_COLLECTION]: review
};
type Value = PopfeedList | PopfeedListItem | PopfeedReview;
type Collection = Value['$type'];
type Ref = { uri: string; cid: string };
type Scope = { media: LogMedia; reviews?: boolean } | 'favorites';
const APPLY = 'com.atproto.repo.applyWrites';
const MAX_PAGES = 250;
const MAX_WRITES = 100;

function valid<C extends Collection>(
	collection: C,
	value: unknown
): value is Extract<Value, { $type: C }> {
	return is(schemas[collection], value);
}

// Popfeed also holds books, games and older records with different metadata.
// Only bypass schema errors when the record is demonstrably outside this edit.
function unrelated(collection: Collection, value: unknown, scope: Scope, favoriteUri?: string) {
	if (
		collection === LIST_COLLECTION ||
		!value ||
		typeof value !== 'object' ||
		!('$type' in value) ||
		value.$type !== collection
	)
		return false;
	if (scope === 'favorites') {
		return (
			'listUri' in value && isCanonicalResourceUri(value.listUri) && value.listUri !== favoriteUri
		);
	}
	if (!('creativeWorkType' in value) || typeof value.creativeWorkType !== 'string') return false;
	if (value.creativeWorkType !== scope.media.creativeWorkType)
		return is(schemas[collection].object.shape.creativeWorkType, value.creativeWorkType);
	const identifiers = 'identifiers' in value ? value.identifiers : null;
	if (!identifiers || typeof identifiers !== 'object' || !('tmdbId' in identifiers)) return false;
	const media = mediaIdentityOf({ creativeWorkType: value.creativeWorkType, identifiers });
	return media !== undefined && media.tmdbId !== scope.media.tmdbId;
}

export function assertTarget(expected: Ref | null, actual?: Ref) {
	if (expected?.uri !== actual?.uri || expected?.cid !== actual?.cid)
		error(409, 'This entry changed. Reload before editing it.');
}

// Also stop waiting for transports which ignore abort. A timed-out POST is never replayed.
async function bounded<T>(signal: AbortSignal, request: Promise<T>): Promise<T> {
	let abort: () => void;
	const cancelled = new Promise<never>((_, reject) => {
		abort = () => reject(signal.reason);
		if (signal.aborted) abort();
		else signal.addEventListener('abort', abort, { once: true });
	});
	try {
		return await Promise.race([request, cancelled]);
	} finally {
		signal.removeEventListener('abort', abort!);
	}
}

export async function readWatch(client: Client, did: Did, scope: Scope) {
	const controller = new AbortController();
	const deadline = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]);
	const revisions = new Map<string, string>();
	let pages = 0;
	function pageSignal() {
		deadline.throwIfAborted();
		return AbortSignal.any([deadline, AbortSignal.timeout(6000)]);
	}
	function readFailure(status: number): never {
		if (status === 401 || status === 403) error(status, 'Sign in again to load your library.');
		if (status === 429) error(429, 'Too many requests. Wait before reloading your library.');
		error(502, 'Could not load your library. Reload to try again.');
	}
	async function head() {
		const signal = pageSignal();
		const result = await bounded(
			signal,
			client.get('com.atproto.sync.getLatestCommit', { params: { did }, signal })
		);
		if (!result.ok) readFailure(result.status);
		if (!isCid(result.data.cid)) error(502, 'Invalid library revision.');
		return result.data.cid;
	}
	async function read<C extends Collection>(
		collection: C,
		include: (value: Value) => boolean,
		favoriteUri?: string
	) {
		const records: WatchRecord<Extract<Value, { $type: C }>>[] = [];
		const cursors = new Set<string>();
		let cursor: string | undefined;
		do {
			if (++pages > MAX_PAGES) error(413, 'Your library is too large to update safely here.');
			const signal = pageSignal();
			const response = await bounded(
				signal,
				client.get('com.atproto.repo.listRecords', {
					params: { repo: did, collection, limit: 100, cursor },
					signal
				})
			);
			if (!response.ok) readFailure(response.status);
			const { records: rows } = response.data;
			if (!Array.isArray(rows) || rows.length > 100) error(502, `Incomplete ${collection} page.`);
			for (const { uri, cid, value } of rows) {
				if (!isCanonicalResourceUri(uri) || !isCid(cid) || revisions.has(uri))
					error(502, 'Could not verify a record in your library. Nothing was saved.');
				const parsed = parseCanonicalResourceUri(uri);
				if (parsed.repo !== did || parsed.collection !== collection || !isTid(parsed.rkey))
					error(502, `Unexpected ${collection} record address.`);
				revisions.set(uri, cid);
				if (!valid(collection, value)) {
					if (unrelated(collection, value, scope, favoriteUri)) continue;
					error(502, 'An entry uses an unsupported format. Check it before editing.');
				}
				if (include(value)) records.push({ uri, cid, value });
			}
			cursor = response.data.cursor;
			if (cursor !== undefined) {
				if (typeof cursor !== 'string' || !cursor || cursors.has(cursor))
					error(502, `Incomplete ${collection} page.`);
				cursors.add(cursor);
			}
		} while (cursor);
		return records;
	}
	try {
		const commit = await head();
		const allLists = read(LIST_COLLECTION, () => true);
		const matches = (value: Value) =>
			scope !== 'favorites' &&
			value.$type !== LIST_COLLECTION &&
			value.creativeWorkType === scope.media.creativeWorkType &&
			value.identifiers.tmdbId === String(scope.media.tmdbId);
		const [lists, items, reviews] = await Promise.all([
			allLists,
			scope === 'favorites'
				? allLists.then((lists) => {
						const favorite = pickFavoritesList(lists);
						return favorite
							? read(
									LIST_ITEM_COLLECTION,
									(value) => value.$type === LIST_ITEM_COLLECTION && value.listUri === favorite.uri,
									favorite.uri
								)
							: [];
					})
				: read(LIST_ITEM_COLLECTION, matches),
			scope !== 'favorites' && scope.reviews ? read(REVIEW_COLLECTION, matches) : []
		]);
		if ((await head()) !== commit)
			error(409, 'Your library changed while loading. Reload before editing.');
		return { lists, items, reviews, commit, revisions };
	} catch (cause) {
		if (isHttpError(cause)) throw cause;
		error(504, 'Your library could not be read in time. Reload to try again.');
	} finally {
		controller.abort();
	}
}

type Snapshot = Awaited<ReturnType<typeof readWatch>>;
function batch(did: Did, snapshot: Snapshot) {
	const changes = new Map<
		ResourceUri,
		{ ref: Ref; value?: Value; kind: 'create' | 'update' | 'delete' }
	>();
	function stage(collection: Collection, value?: Value, previous?: Ref, newKey?: string) {
		const uri = previous?.uri ?? `at://${did}/${collection}/${newKey ?? createTID()}`;
		if (!isCanonicalResourceUri(uri)) error(409, 'Invalid record address.');
		const parsed = parseCanonicalResourceUri(uri);
		if (
			parsed.repo !== did ||
			parsed.collection !== collection ||
			!isTid(parsed.rkey) ||
			snapshot.revisions.get(uri) !== previous?.cid ||
			changes.has(uri)
		)
			error(409, 'Your library changed. Reload before editing.');
		if (changes.size >= MAX_WRITES) error(413, 'Too many records to change at once.');
		const ref = { uri, cid: '' };
		changes.set(uri, { ref, value, kind: !value ? 'delete' : previous ? 'update' : 'create' });
		return ref;
	}
	function save(value: Value, previous?: Ref, newKey?: string) {
		if (!valid(value.$type, value)) error(422, 'Invalid record. Nothing was saved.');
		return stage(value.$type, value, previous, newKey);
	}
	function remove(entries: WatchRecord<Value>[]) {
		for (const entry of entries) stage(entry.value.$type, undefined, entry);
	}
	async function apply(client: Client) {
		if (!changes.size) return;
		const entries = [...changes.values()];
		const writes = entries.map(({ ref, value, kind }) => {
			const { collection, rkey } = parseCanonicalResourceUri(ref.uri as ResourceUri);
			if (!value || kind === 'delete')
				return { $type: `${APPLY}#delete` as const, collection, rkey };
			return { $type: `${APPLY}#${kind}` as const, collection, rkey, value };
		});
		// swapCommit covers every observed revision, including list identity and absence.
		const signal = AbortSignal.timeout(15000);
		try {
			const result = await bounded(
				signal,
				client.post(APPLY, { input: { repo: did, swapCommit: snapshot.commit, writes }, signal })
			);
			if (!result.ok) {
				if (result.status === 429) error(429, 'Too many requests. Wait and reload before editing.');
				if (result.status === 401 || result.status === 403)
					error(result.status, 'Sign in again to update your library.');
				if (result.data.error === 'InvalidSwap')
					error(409, 'Your library changed. Reload before editing.');
				throw new Error('Unconfirmed batch');
			}
			const { commit, results } = result.data;
			if (
				!isCid(commit?.cid) ||
				commit.cid === snapshot.commit ||
				results?.length !== writes.length
			)
				throw new Error('Unconfirmed commit');
			for (const [i, { ref, value }] of entries.entries()) {
				const row = results[i];
				if (row.$type !== `${writes[i].$type}Result`) throw new Error('Unexpected result');
				if (value) {
					if (!('uri' in row) || row.uri !== ref.uri || !isCid(row.cid))
						throw new Error('Unexpected record');
					ref.cid = row.cid;
				}
			}
		} catch (cause) {
			if (isHttpError(cause)) throw cause;
			await notify([...changes.keys()]);
			error(409, 'Could not confirm the save. Check your library before trying again.');
		}
		if (!(await notify([...changes.keys()])))
			error(409, 'Saved, but the display may be out of date. Reload to check your library.');
	}
	return { save, remove, apply };
}

async function notify(uris: ResourceUri[]) {
	const signal = AbortSignal.timeout(12000);
	let ok = true;
	for (let i = 0; i < uris.length; i += 25) {
		if (signal.aborted) return false;
		try {
			const res = await bounded(
				signal,
				contrail.post('watch.atmo.notifyOfUpdate', {
					input: { uris: uris.slice(i, i + 25) },
					signal
				})
			);
			if (!res.ok || res.data.errors?.length) ok = false;
		} catch {
			ok = false;
		}
	}
	return ok;
}

export async function withWatchWriter<T>(
	client: Client,
	did: Did,
	scope: Scope,
	run: (
		context: Snapshot & { signal: AbortSignal } & Pick<ReturnType<typeof batch>, 'save' | 'remove'>
	) => Promise<T>
) {
	const snapshot = await readWatch(client, did, scope);
	const { save, remove, apply } = batch(did, snapshot);
	const controller = new AbortController();
	const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
	let result: T;
	try {
		result = await bounded(signal, run({ ...snapshot, save, remove, signal }));
	} catch (cause) {
		if (signal.aborted) error(504, 'Preparing this change took too long. Nothing was saved.');
		throw cause;
	} finally {
		controller.abort();
	}
	await apply(client);
	return result;
}

// An automatically discarded copy contributes no metadata to its replacement. Unknown
// extensions, notes, progress and identifiers belong to the author, not this editor.
const disposableFields = new Set([
	'$type',
	'listUri',
	'listType',
	'title',
	'creativeWorkType',
	'identifiers',
	'addedAt',
	'poster',
	'posterUrl',
	'backdrop',
	'backdropUrl',
	'releaseDate',
	'genres',
	'mainCredit',
	'mainCreditRole'
]);
export function disposableItem(value: PopfeedListItem, marker = false) {
	return (
		Object.keys(value).every(
			(key) =>
				disposableFields.has(key) ||
				(!marker && key === 'position') ||
				(marker && (key === 'completedAt' || (key === 'status' && value.status === '#finished')))
		) && Object.keys(value.identifiers).every((key) => ['$type', 'tmdbId', 'imdbId'].includes(key))
	);
}
