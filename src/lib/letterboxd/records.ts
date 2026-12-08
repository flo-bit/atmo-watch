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
import { importRkey, importedList, watchedAt } from './keys';
import { truncateBytes } from './text';

export { importRkey, importedList, tidDate, watchedAt } from './keys';

export type RecordMetadata = LogMetadata;

export type ImportList = { uri: CanonicalResourceUri; listType?: string };

const MAX_TEXT_BYTES = 100_000;

function media(item: { tmdbId: number; posterUrl?: string }) {
	return { creativeWorkType: 'movie' as const, tmdbId: item.tmdbId, posterUrl: item.posterUrl };
}

/** A diary row: the same review record the log dialog writes. */
export function buildImportReview(item: ImportReview, metadata: RecordMetadata) {
	return buildReviewRecord({
		media: media(item),
		metadata,
		tags: item.tags.map((tag) => truncateBytes(tag, 50)).filter(Boolean),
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
		name: truncateBytes(item.list.name, 100),
		...(item.description ? { description: truncateBytes(item.description, 500) } : {}),
		...(item.list.listType ? { listType: item.list.listType } : {}),
		createdAt: watchedAt(item.list.date),
		tags: item.tags.map((tag) => truncateBytes(tag, 50)).filter(Boolean),
		...buildImportListFields(item, did)
	};
}
