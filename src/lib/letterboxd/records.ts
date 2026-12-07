import type { CanonicalResourceUri } from '@atcute/lexicons';
import type { Main as ListItemRecord } from '$lib/contrail/types/types/social/popfeed/feed/listItem';
import type { Main as ReviewRecord } from '$lib/contrail/types/types/social/popfeed/feed/review';
import type { ImportListItem, ImportReview } from './plan';

export const REVIEW_COLLECTION = 'social.popfeed.feed.review';
export const LIST_COLLECTION = 'social.popfeed.feed.list';
export const LIST_ITEM_COLLECTION = 'social.popfeed.feed.listItem';

/** The fields `getReviewRecordMetadata` returns, with the backdrop already resolved to a URL. */
export type RecordMetadata = {
	title: string;
	genres: string[];
	imdbId?: string;
	backdropUrl?: string;
	releaseDate?: string;
	mainCredit?: string;
	mainCreditRole?: 'director' | 'network' | 'creator' | 'studio';
};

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

function mediaFields(item: { tmdbId: number; posterUrl?: string }, metadata: RecordMetadata) {
	return {
		identifiers: {
			tmdbId: String(item.tmdbId),
			...(metadata.imdbId ? { imdbId: metadata.imdbId } : {})
		},
		creativeWorkType: 'movie' as const,
		title: metadata.title,
		genres: metadata.genres,
		...(item.posterUrl ? { posterUrl: item.posterUrl } : {}),
		...(metadata.backdropUrl ? { backdropUrl: metadata.backdropUrl } : {}),
		...(metadata.releaseDate ? { releaseDate: metadata.releaseDate } : {}),
		...(metadata.mainCredit ? { mainCredit: metadata.mainCredit } : {}),
		...(metadata.mainCreditRole ? { mainCreditRole: metadata.mainCreditRole } : {})
	};
}

export function buildReviewRecord(item: ImportReview, metadata: RecordMetadata): ReviewRecord {
	return {
		$type: REVIEW_COLLECTION,
		...mediaFields(item, metadata),
		rating: item.rating,
		createdAt: watchedAt(item.date),
		text: truncateBytes(item.text, MAX_TEXT_BYTES),
		containsSpoilers: false,
		facets: [],
		isRevisit: item.isRevisit,
		tags: item.tags.map((tag) => tag.slice(0, 50))
	} as ReviewRecord;
}

export function buildListItemRecord(
	item: ImportListItem,
	list: ImportList,
	metadata: RecordMetadata
): ListItemRecord {
	const at = watchedAt(item.date);
	return {
		$type: LIST_ITEM_COLLECTION,
		listUri: list.uri,
		...(list.listType ? { listType: list.listType } : {}),
		...mediaFields(item, metadata),
		addedAt: at,
		...(item.kind === 'watched' ? { completedAt: at, status: '#finished' as const } : {})
	} as ListItemRecord;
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
