import type { CanonicalResourceUri } from '@atcute/lexicons';
import { buildListItemRecord, buildReviewRecord, type LogMetadata } from '$lib/server/log-records';
import type { ImportListItem, ImportReview } from './plan';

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

/** A watched film (dated) or a watchlist entry. */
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
export function importRkey(item: { kind: string; tmdbId: number; date: string }) {
	const key = `${item.kind}|${item.tmdbId}|${item.kind === 'review' ? item.date : ''}`;
	const micros =
		BigInt(Date.parse(watchedAt(item.date))) * 1000n + BigInt(hash(key, 1) % 1_000_000);
	let value = (micros << 10n) | BigInt(hash(key, 2) % 1024);
	let tid = '';
	for (let index = 0; index < 13; index++) {
		tid = TID_ALPHABET[Number(value & 31n)] + tid;
		value >>= 5n;
	}
	return tid;
}
