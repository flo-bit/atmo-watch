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

/**
 * A record key that is the same every time the same item is imported, so a
 * retried batch can't create a second copy. It is a valid TID on the item's
 * date, with the sub-second part and clock id taken from a hash of the item.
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
		const list = item.list.uri ?? `${item.list.listType ?? ''}|${item.list.name}|${item.list.date}`;
		key = item.kind === 'list' ? `list|${list}` : `listItem|${list}|${item.tmdbId}`;
		date = item.list.date;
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
