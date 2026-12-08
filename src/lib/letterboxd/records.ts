import type { CanonicalResourceUri } from '@atcute/lexicons';
import { buildListItemRecord, buildReviewRecord, type LogMetadata } from '$lib/server/log-records';
import { LIST_COLLECTION, LIST_ITEM_COLLECTION } from '$lib/server/log-records';
import type {
	ImportListEntry,
	ImportListItem,
	ImportListRecord,
	ImportListRef,
	ImportReview
} from './plan';

export type RecordMetadata = LogMetadata;

export type ImportList = { uri: CanonicalResourceUri; listType?: string };

const MAX_TEXT_BYTES = 100_000;

/** A date without a time is stored as 12:00 UTC on that day. */
export function watchedAt(date: string) {
	return `${date.slice(0, 10)}T12:00:00.000Z`;
}

function truncateBytes(text: string, maxBytes: number) {
	const encoder = new TextEncoder();
	if (encoder.encode(text).length <= maxBytes) return text;
	let result = '';
	let size = 0;
	for (const char of text) {
		size += encoder.encode(char).length;
		if (size > maxBytes) break;
		result += char;
	}
	return result;
}

function media(item: { tmdbId: number; posterUrl?: string }) {
	return { creativeWorkType: 'movie' as const, tmdbId: item.tmdbId, posterUrl: item.posterUrl };
}

/** A diary row: the same review record the log dialog writes. */
export function buildImportReview(item: ImportReview, metadata: RecordMetadata) {
	return buildReviewRecord({
		media: media(item),
		metadata,
		tags: item.tags.map((tag) => tag.slice(0, 50)),
		log: {
			createdAt: watchedAt(item.date),
			rating: item.rating,
			text: truncateBytes(item.text, MAX_TEXT_BYTES),
			containsSpoilers: false,
			isRevisit: item.isRevisit
		}
	});
}

/** A watched film (dated), a watchlist entry or a liked film. */
export function buildImportListItem(
	item: ImportListItem,
	list: ImportList,
	metadata: RecordMetadata
) {
	const at = watchedAt(item.date);
	return buildListItemRecord({
		listUri: list.uri,
		listType: list.listType,
		media: media(item),
		metadata,
		addedAt: at,
		...(item.kind === 'watched' ? { completedAt: at } : {})
	});
}

/** The URI a new list gets (see `importRkey`), or the existing list's. */
export function importListUri(did: string, list: ImportListRef) {
	return (list.uri ??
		`at://${did}/${LIST_COLLECTION}/${importRkey({ kind: 'list', list })}`) as CanonicalResourceUri;
}

export function importListItemUri(did: string, item: Pick<ImportListEntry, 'list' | 'tmdbId'>) {
	return `at://${did}/${LIST_ITEM_COLLECTION}/${importRkey({ kind: 'listItem', ...item })}`;
}

/** A film in an imported list, with its note. */
export function buildImportListEntry(item: ImportListEntry, did: string, metadata: RecordMetadata) {
	return {
		...buildListItemRecord({
			listUri: importListUri(did, item.list),
			listType: item.list.listType,
			media: media(item),
			metadata,
			addedAt: watchedAt(item.date)
		}),
		...(item.note ? { description: truncateBytes(item.note, 5000) } : {})
	};
}

/** A new list's record; for an existing list, the changed fields only. */
export function buildImportListFields(item: ImportListRecord, did: string) {
	const uris = item.itemOrder.map((entry) =>
		typeof entry === 'number' ? importListItemUri(did, { list: item.list, tmdbId: entry }) : entry
	);
	// Item URIs are deterministic, so a re-run after a skipped film can name one twice.
	return { ordered: true, itemOrder: [...new Set(uris)] };
}

export function buildImportList(item: ImportListRecord, did: string) {
	return {
		$type: LIST_COLLECTION,
		name: item.list.name,
		...(item.description ? { description: item.description } : {}),
		...(item.list.listType ? { listType: item.list.listType } : {}),
		createdAt: watchedAt(item.list.date),
		tags: item.tags,
		...buildImportListFields(item, did)
	};
}

const TID_ALPHABET = '234567abcdefghijklmnopqrstuvwxyz';

function hash(value: string, seed: number) {
	let result = 0x811c9dc5 ^ seed;
	for (let index = 0; index < value.length; index++) {
		result ^= value.charCodeAt(index);
		result = Math.imul(result, 0x01000193);
	}
	return result >>> 0;
}

function rkeyOf(uri: string) {
	return uri.slice(uri.lastIndexOf('/') + 1);
}

/** The day a TID record key was made, or undefined for other keys. */
export function tidDate(rkey: string) {
	if (!/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/.test(rkey)) return undefined;
	let value = 0n;
	for (const char of rkey) value = (value << 5n) | BigInt(TID_ALPHABET.indexOf(char));
	const date = new Date(Number((value >> 10n) / 1000n));
	return Number.isNaN(date.getTime()) ? undefined : date.toISOString().slice(0, 10);
}

/**
 * The list a ref points to as an import made it: a new list, or an existing
 * one whose record key is the one an import gives a list of this name and
 * type (on the date the key holds). Undefined for any other list.
 */
export function importedList(list: ImportListRef): ImportListRef | undefined {
	if (!list.uri) return list;
	const rkey = rkeyOf(list.uri);
	const date = tidDate(rkey);
	if (!date) return undefined;
	const made = { name: list.name, date, ...(list.listType ? { listType: list.listType } : {}) };
	return importRkey({ kind: 'list', list: made }) === rkey ? made : undefined;
}

/**
 * A record key that is the same every time the same item is imported, so a
 * retried batch can't create a second copy. It is a valid TID on the item's
 * date, with the sub-second part and clock id taken from a hash of the item.
 * A film in a list an import made gets the same key whether the list is new
 * or was found again by a later run, so a re-run finishes the first one.
 */
export function importRkey(
	item:
		| { kind: string; tmdbId: number; date: string }
		| { kind: 'list'; list: ImportListRef }
		| { kind: 'listItem'; list: ImportListRef; tmdbId: number }
) {
	let key: string;
	let date: string;
	if ('list' in item) {
		const made = item.kind === 'list' ? { ...item.list, uri: undefined } : importedList(item.list);
		const ref = made ?? item.list;
		const list = made ? `${ref.listType ?? ''}|${ref.name}|${ref.date}` : item.list.uri!;
		key =
			item.kind === 'list'
				? `list|${list}`
				: `listItem|${list}|${(item as { tmdbId: number }).tmdbId}`;
		date = ref.date;
	} else {
		key = `${item.kind}|${item.tmdbId}|${item.kind === 'review' ? item.date : ''}`;
		date = item.date;
	}
	const micros = BigInt(Date.parse(watchedAt(date))) * 1000n + BigInt(hash(key, 1) % 1_000_000);
	let value = (micros << 10n) | BigInt(hash(key, 2) % 1024);
	let tid = '';
	for (let index = 0; index < 13; index++) {
		tid = TID_ALPHABET[Number(value & 31n)] + tid;
		value >>= 5n;
	}
	return tid;
}
