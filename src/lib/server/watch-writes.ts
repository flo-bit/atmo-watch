import type { Client } from '@atcute/client';
import {
	isCanonicalResourceUri,
	parseCanonicalResourceUri,
	type Did,
	type ResourceUri
} from '@atcute/lexicons';
import { is } from '@atcute/lexicons/validations';
import {
	LIST_COLLECTION,
	LIST_ITEM_COLLECTION,
	REVIEW_COLLECTION,
	type LogMedia,
	type PopfeedList,
	type PopfeedListItem,
	type PopfeedReview,
	type WatchRecord
} from '@atmo-dev/kit/watch-data';
import { error } from '@sveltejs/kit';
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

function valid<C extends Collection>(
	collection: C,
	value: unknown
): value is Extract<Value, { $type: C }> {
	return is(schemas[collection], value);
}

function ownedKey(did: Did, collection: Collection, uri: string) {
	if (!isCanonicalResourceUri(uri)) error(502, 'Invalid record address');
	const parsed = parseCanonicalResourceUri(uri);
	if (parsed.repo !== did || parsed.collection !== collection)
		error(502, 'Unexpected record owner or collection');
	return parsed.rkey;
}

function matchesMedia(value: Value, media: LogMedia) {
	return (
		value.$type === LIST_COLLECTION ||
		(value.creativeWorkType === media.creativeWorkType &&
			value.identifiers.tmdbId === String(media.tmdbId))
	);
}

/** Validate without parsing into a projection: even unknown fields affect safe conversions. */
async function read<C extends Collection>(
	client: Client,
	did: Did,
	collection: C,
	media?: LogMedia
) {
	const records: WatchRecord<Extract<Value, { $type: C }>>[] = [];
	const cursors = new Set<string>();
	const seen = new Set<string>();
	let cursor: string | undefined;
	do {
		const response = await client.get('com.atproto.repo.listRecords', {
			params: { repo: did, collection, limit: 100, cursor }
		});
		if (!response.ok || !Array.isArray(response.data.records))
			error(502, 'Could not load your records');
		for (const { uri, cid, value } of response.data.records) {
			ownedKey(did, collection, uri);
			if (seen.has(uri) || typeof cid !== 'string' || !cid.trim() || !valid(collection, value))
				error(502, 'Incomplete or invalid records');
			seen.add(uri);
			if (media && !matchesMedia(value, media)) continue;
			records.push({ uri, cid, value });
		}
		cursor = response.data.cursor;
		if (cursor !== undefined) {
			if (typeof cursor !== 'string' || !cursor || cursors.has(cursor))
				error(502, 'Incomplete records');
			cursors.add(cursor);
		}
	} while (cursor);
	return records;
}

export async function readFavoriteItems(client: Client, did: Did, listUri: string) {
	const items = await read(client, did, LIST_ITEM_COLLECTION);
	return items.filter((item) => item.value.listUri === listUri);
}

export async function readMemberships(client: Client, did: Did, media: LogMedia) {
	const [lists, items] = await Promise.all([
		read(client, did, LIST_COLLECTION, media),
		read(client, did, LIST_ITEM_COLLECTION, media)
	]);
	return { lists, items };
}

export function readReviews(client: Client, did: Did, media: LogMedia) {
	return read(client, did, REVIEW_COLLECTION, media);
}

// Reject overlapping submissions in this isolate. Across isolates rely on conditional writes,
// never queue a second clear that might target a different, older review.
const active = new Set<string>();

function writer(authenticated: Client, did: Did, attempted: ResourceUri[]) {
	async function save<T extends Value>(
		value: T,
		previous?: Pick<WatchRecord<Value>, 'uri' | 'cid'>
	) {
		const collection = value.$type;
		if (!valid(collection, value)) error(422, 'Invalid record. Nothing was removed.');
		const rkey = previous ? ownedKey(did, collection, previous.uri) : createTID();
		const uri = `at://${did}/${collection}/${rkey}` as const;
		const input = { repo: did, collection, rkey, record: value as Record<string, unknown> };
		attempted.push(uri);
		const response = previous
			? await authenticated.post('com.atproto.repo.putRecord', {
					input: { ...input, swapRecord: previous.cid }
				})
			: await authenticated.post('com.atproto.repo.createRecord', { input });
		if (
			!response.ok ||
			response.data.uri !== uri ||
			typeof response.data.cid !== 'string' ||
			!response.data.cid.trim()
		)
			error(409, 'Could not verify the saved record');
		return { uri, cid: response.data.cid, value };
	}
	async function remove(records: WatchRecord<Value>[]) {
		for (const { uri, cid, value } of records) {
			const collection = value.$type;
			const rkey = ownedKey(did, collection, uri);
			attempted.push(uri as ResourceUri);
			const response = await authenticated.post('com.atproto.repo.deleteRecord', {
				input: { repo: did, collection, rkey, swapRecord: cid },
				as: null
			});
			if (!response.ok) error(409, 'Could not remove the previous record');
		}
	}
	return { save, remove };
}

/** Contrail fetches each URI from the PDS, including checking for deletions. */
async function reconcile(uris: ResourceUri[]) {
	for (let i = 0; i < uris.length; i += 25) {
		try {
			const result = await contrail.post('watch.atmo.notifyOfUpdate', {
				input: { uris: uris.slice(i, i + 25) }
			});
			if (!result.ok || result.data.errors?.length) throw new Error('Index update failed');
		} catch {
			error(502, 'Could not confirm your changes. Check your diary and lists before trying again.');
		}
	}
}

export async function withWatchWriter<T>(
	client: Client,
	did: Did,
	media: LogMedia,
	run: (writes: ReturnType<typeof writer>) => Promise<T>
) {
	const key = `${did}/${media.creativeWorkType}/${media.tmdbId}`;
	if (active.has(key)) error(409, 'This title is already being updated. Refresh to check it.');
	active.add(key);
	const attempted: ResourceUri[] = [];
	try {
		// Automatic notify is best effort. A failure there does not undo a successful PDS write.
		let missedNotification = false;
		const authenticated = contrail.authenticated(client, {
			onNotificationError: () => {
				missedNotification = true;
			}
		});
		let result: T;
		try {
			result = await run(writer(authenticated, did, attempted));
		} catch (cause) {
			if (!attempted.length) throw cause;
			// Even a failed response can follow a commit. Never replay the plan or roll it back.
			await reconcile(attempted);
			error(
				409,
				'Some changes may have been saved. Refresh and check this title before trying again.'
			);
		}
		if (missedNotification) await reconcile(attempted);
		return result;
	} finally {
		active.delete(key);
	}
}
