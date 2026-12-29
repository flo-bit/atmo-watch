import type { CanonicalResourceUri } from '@atcute/lexicons';
import {
	buildListItemRecord,
	buildReviewRecord,
	watchedItemDates,
	type LogMetadata
} from '$lib/server/log-records';
import { LIST_COLLECTION, LIST_ITEM_COLLECTION } from '$lib/server/log-records';
import type {
	ImportListEntry,
	ImportListItem,
	ImportListRecord,
	ImportListRef,
	ImportReview
} from './plan';
import { importRkey, watchedAt } from './keys';
import { truncateBytes } from './text';

export { importRkey, importedList, tidDate, watchedAt } from './keys';

export type RecordMetadata = LogMetadata;

export type ImportList = { uri: CanonicalResourceUri; listType?: string };

const MAX_TEXT_BYTES = 100_000;

function media(item: { tmdbId: number; creativeWorkType?: 'tv_show'; posterUrl?: string }) {
	return {
		creativeWorkType: item.creativeWorkType ?? ('movie' as const),
		tmdbId: item.tmdbId,
		posterUrl: item.posterUrl
	};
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
		...(item.kind === 'watched'
			? watchedItemDates(at, item.diary ? 'log' : 'marker')
			: { addedAt: at })
	});
}

/** The URI a new list gets (see `importRkey`), or the existing list's. */
export function importListUri(did: string, list: ImportListRef) {
	return (list.uri ??
		`at://${did}/${LIST_COLLECTION}/${importRkey({ kind: 'list', list })}`) as CanonicalResourceUri;
}

export function importListItemUri(
	did: string,
	item: Pick<ImportListEntry, 'list' | 'tmdbId' | 'creativeWorkType'>
) {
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

export function buildImportList(item: ImportListRecord) {
	return {
		$type: LIST_COLLECTION,
		name: truncateBytes(item.list.name, 100),
		...(item.description ? { description: truncateBytes(item.description, 500) } : {}),
		...(item.list.listType ? { listType: item.list.listType } : {}),
		createdAt: watchedAt(item.list.date),
		tags: item.tags.map((tag) => truncateBytes(tag, 50)).filter(Boolean),
		ordered: !item.list.keepUnordered,
		itemOrder: [] as string[]
	};
}
