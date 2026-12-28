import { backfillUser, isAccountHidden } from '@atmo-dev/contrail';
import { contrail, getProjection } from '$lib/contrail-client.server';
import { mediaListPage } from '$lib/server/contrail/media-list-page';
import { timed } from '$lib/server/timing';
import { isLikedList } from '$lib/liked';
import type * as ListRecords from '$lib/contrail/types/types/watch/atmo/list/listRecords';
import type * as ListItemRecords from '$lib/contrail/types/types/watch/atmo/listItem/listRecords';
import { uriOwner } from '$lib/server/contrail/list-owner';
import {
	recordPoster,
	yearOf,
	type MediaListModel,
	type MediaSummary,
	type WatchActor
} from '@atmo-dev/kit/watch-data';
import { fillMissingPosters } from '$lib/tmdb-posters.server';
import type { ActorIdentifier, ResourceUri } from '@atcute/lexicons';

type ListItemRecord = Pick<ListItemRecords.Record, 'uri' | 'did' | 'value'>;
type ListRecord = Pick<ListRecords.Record, 'uri' | 'rkey' | 'value'> & { cid?: string };

export function listItemToMedia(record: ListItemRecord): MediaSummary | undefined {
	const creativeWorkType = record.value.creativeWorkType;
	if (creativeWorkType !== 'movie' && creativeWorkType !== 'tv_show') return undefined;
	// popfeed's own list items may carry only the TMDB id; the title comes from TMDB then.
	if (!record.value.identifiers.tmdbId) return undefined;

	const tmdbId = Number(record.value.identifiers.tmdbId);
	if (!Number.isSafeInteger(tmdbId) || tmdbId <= 0) return undefined;

	return {
		creativeWorkType,
		tmdbId,
		title: record.value.title ?? '',
		poster: recordPoster(record.did, record.value),
		year: yearOf(record.value.releaseDate)
	};
}

export function orderListItems<
	T extends { uri: string; value: { position?: number; addedAt: string } }
>(records: T[], itemOrder: string[] | undefined) {
	const explicitOrder = new Map((itemOrder ?? []).map((uri, index) => [uri, index]));

	return [...records].sort((left, right) => {
		const leftOrder = explicitOrder.get(left.uri);
		const rightOrder = explicitOrder.get(right.uri);
		if (leftOrder !== undefined || rightOrder !== undefined) {
			return (leftOrder ?? Number.MAX_SAFE_INTEGER) - (rightOrder ?? Number.MAX_SAFE_INTEGER);
		}

		const leftPosition = left.value.position;
		const rightPosition = right.value.position;
		if (leftPosition !== undefined || rightPosition !== undefined) {
			return (leftPosition ?? Number.MAX_SAFE_INTEGER) - (rightPosition ?? Number.MAX_SAFE_INTEGER);
		}

		return Date.parse(right.value.addedAt) - Date.parse(left.value.addedAt);
	});
}

function buildList(
	record: ListRecord,
	author: WatchActor,
	itemCount: number,
	previewItems: MediaSummary[]
): MediaListModel & { cid?: string } {
	return {
		uri: record.uri,
		cid: record.cid,
		rkey: record.rkey,
		author,
		name: record.value.name,
		description: record.value.description?.trim() ?? '',
		listType: record.value.listType,
		ordered: record.value.ordered ?? false,
		createdAt: record.value.createdAt,
		itemCount: Math.max(itemCount, previewItems.length),
		previewItems: previewItems.slice(0, 10)
	};
}

export async function getActorLists(
	actor: string,
	{ previews = true }: { previews?: boolean } = {}
) {
	const records: ListRecords.Record[] = [];
	let cursor: string | undefined;

	do {
		const response = await contrail.get('watch.atmo.list.listRecords', {
			params: {
				actor: actor as ActorIdentifier,
				cursor,
				limit: 200,
				order: 'desc',
				itemsCountMin: 1,
				hydrateItems: previews ? 10 : undefined
			}
		});
		if (!response.ok) throw new Error(`Could not load lists from Contrail (${response.status})`);
		records.push(...response.data.records);
		cursor = response.data.cursor;
	} while (cursor);

	return records;
}

/** The items of a list: only its owner's, as anyone can write an item that names any list. */
export async function getListItems(listUri: ResourceUri) {
	const records: ListItemRecord[] = [];
	const owner = uriOwner(listUri);
	if (!owner) return records;
	let cursor: string | undefined;

	do {
		const response = await contrail.get('watch.atmo.listItem.listRecords', {
			params: { actor: owner as ActorIdentifier, listUri, cursor, limit: 200 }
		});
		if (!response.ok) {
			throw new Error(`Could not load list items from Contrail (${response.status})`);
		}
		records.push(...response.data.records);
		cursor = response.data.cursor;
	} while (cursor);

	return records;
}

/** `posters`: look up missing preview posters (only needed where the previews show). */
export async function getProfileMediaLists(
	author: WatchActor,
	records?: ListRecords.Record[],
	{ posters = true }: { posters?: boolean } = {}
): Promise<MediaListModel[]> {
	const lists = records ?? (await getActorLists(author.did));
	// Liked films are not a list people curate; they show apart from the Lists tab.
	const models = lists
		.filter((record) => !isLikedList(record.value))
		.map((record) => {
			const preview = orderListItems(record.items ?? [], record.value.itemOrder)
				.map(listItemToMedia)
				.filter((item) => !!item);
			return buildList(record, author, record.itemsCount ?? 0, preview);
		});
	if (posters) await fillMissingPosters(models.flatMap((list) => list.previewItems));
	return models;
}

export async function getMediaListPage({
	uri,
	author,
	page,
	pageSize = 60
}: {
	uri: ResourceUri;
	author: WatchActor;
	page: number;
	pageSize?: number;
}) {
	const { db, config } = await getProjection();
	const owner = uriOwner(uri);
	if (!owner || (await isAccountHidden(db, owner))) return null;
	// Keep the actor-scoped listItem endpoint's opportunistic cold backfill.
	// On an indexed repo this only checks completion, never reads the full list.
	await backfillUser(db, owner, 'social.popfeed.feed.listItem', Date.now() + 3000, config, {
		maxRetries: 0,
		requestTimeout: 3000
	});
	const result = await timed('db.mediaListPage', () => mediaListPage(db, uri, page, pageSize));
	if (!result) return null;

	const items: MediaSummary[] = [];
	const previews: MediaSummary[] = [];
	for (const row of result.rows) {
		const media = listItemToMedia(row);
		if (!media) continue;
		if (row.preview) previews.push(media);
		if (row.onPage) items.push(media);
	}
	await fillMissingPosters(items);
	return {
		list: buildList(result.record, author, result.itemCount, previews),
		items,
		currentPage: result.currentPage,
		totalPages: result.totalPages
	};
}
