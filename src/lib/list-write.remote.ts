import { command, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { createTID } from '@svelte-atproto/oauth/helper';
import type { Client } from '@atcute/client';
import { isCanonicalResourceUri, parseCanonicalResourceUri } from '@atcute/lexicons';
import type { CanonicalResourceUri, Did, Nsid } from '@atcute/lexicons';
import * as v from 'valibot';
import { contrail } from '$lib/contrail-client.server';
import type { Main as ListRecord } from '$lib/contrail/types/types/social/popfeed/feed/list';
import type { Main as ListItemRecord } from '$lib/contrail/types/types/social/popfeed/feed/listItem';
import type * as ListItemRecords from '$lib/contrail/types/types/watch/atmo/listItem/listRecords';
import { backdropUrl } from '$lib/images';
import {
	FAVORITE_SLOTS,
	FAVORITES_LIST_NAME,
	FAVORITES_LIST_TYPE,
	mergeItemOrder,
	pickFavoritesList,
	planFavorites
} from '$lib/favorites';
import { isLikedList, LIKED_LIST_NAME, LIKED_LIST_TYPE } from '$lib/liked';
import { defaultWatchedListName, isWatchedList, orderListItems } from '$lib/lists.server';
import {
	diaryEntries,
	pickWatchlist,
	toMediaListState,
	watchlistsFor,
	watchlistType,
	defaultWatchlistName,
	type MediaListState,
	type StateReview
} from '$lib/server/media-state';
import { findOrCreateList, oldestFirst } from '$lib/server/find-or-create-list';
import { getReviewRecordMetadata } from '$lib/tmdb.server';

const LIST_COLLECTION = 'social.popfeed.feed.list';
const LIST_ITEM_COLLECTION = 'social.popfeed.feed.listItem';
const REVIEW_COLLECTION = 'social.popfeed.feed.review';
const MAX_POSTER_SIZE = 2_000_000;

function isAllowedPosterUrl(value: string) {
	const url = new URL(value);
	return (
		url.protocol === 'https:' &&
		url.hostname === 'image.tmdb.org' &&
		url.pathname.startsWith('/t/p/')
	);
}

const mediaIdentitySchema = v.object({
	creativeWorkType: v.picklist(['movie', 'tv_show']),
	tmdbId: v.pipe(v.number(), v.integer(), v.minValue(1))
});

const mediaSchema = v.object({
	...mediaIdentitySchema.entries,
	title: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(1000)),
	posterUrl: v.optional(
		v.pipe(
			v.string(),
			v.url(),
			v.maxLength(2048),
			v.check(isAllowedPosterUrl, 'Poster must use the TMDB image service')
		)
	)
});

const listUriSchema = v.pipe(
	v.string(),
	v.maxLength(500),
	v.check((value: string) => {
		if (!isCanonicalResourceUri(value)) return false;
		return parseCanonicalResourceUri(value).collection === LIST_COLLECTION;
	}, 'Invalid list URI')
);

const toggleListMembershipSchema = v.object({
	media: mediaSchema,
	listUri: listUriSchema,
	selected: v.boolean()
});

const createListWithItemSchema = v.object({
	media: mediaSchema,
	name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100)),
	description: v.pipe(v.string(), v.trim(), v.maxLength(500))
});

const saveFavoritesSchema = v.object({
	items: v.pipe(v.array(mediaSchema), v.maxLength(FAVORITE_SLOTS))
});

const setWatchedSchema = v.object({
	media: mediaSchema,
	watched: v.boolean()
});

const setLikedSchema = v.object({
	media: mediaSchema,
	liked: v.boolean()
});

const setStatusSchema = v.object({
	media: mediaSchema,
	selected: v.boolean()
});

export type { MediaListState };

type RepoRecord = {
	uri: string;
	cid: string;
	value: unknown;
};

type StoredListValue = {
	$type?: unknown;
	name?: unknown;
	listType?: unknown;
	[key: string]: unknown;
};

type StoredListItemValue = {
	$type?: unknown;
	listUri?: unknown;
	creativeWorkType?: unknown;
	identifiers?: { tmdbId?: unknown; [key: string]: unknown };
	[key: string]: unknown;
};

type StoredList = {
	uri: CanonicalResourceUri;
	name: string;
	listType?: string;
};

type StoredListItem = {
	cid: string;
	rkey: string;
	value: StoredListItemValue;
};

type PreparedListItem = {
	metadata: Awaited<ReturnType<typeof getReviewRecordMetadata>>;
	poster?: Awaited<ReturnType<typeof uploadPoster>>;
};

function responseMessage(data: unknown, fallback: string) {
	if (data && typeof data === 'object' && 'message' in data && typeof data.message === 'string') {
		return data.message;
	}
	return fallback;
}

function requireSession() {
	const { locals } = getRequestEvent();
	if (!locals.client || !locals.did) error(401, 'Log in to manage lists');
	return { client: locals.client, did: locals.did };
}

function isOwnedRecordUri(
	value: string,
	did: Did,
	collection: Nsid
): value is CanonicalResourceUri {
	if (!isCanonicalResourceUri(value)) return false;
	const parsed = parseCanonicalResourceUri(value);
	return parsed.repo === did && parsed.collection === collection;
}

async function loadRepoRecords(client: Client, did: Did, collection: Nsid) {
	const records: RepoRecord[] = [];
	let cursor: string | undefined;

	do {
		const response = await client.get('com.atproto.repo.listRecords', {
			params: { repo: did, collection, cursor, limit: 100, reverse: true }
		});
		if (!response.ok) {
			error(response.status, responseMessage(response.data, 'Could not load your lists'));
		}

		records.push(...response.data.records);
		cursor = response.data.cursor;
	} while (cursor);

	return records;
}

function toStoredLists(records: RepoRecord[], did: Did) {
	return records.flatMap((record): StoredList[] => {
		const value = record.value as StoredListValue;
		if (
			value.$type !== LIST_COLLECTION ||
			typeof value.name !== 'string' ||
			!isOwnedRecordUri(record.uri, did, LIST_COLLECTION)
		) {
			return [];
		}

		return [
			{
				uri: record.uri,
				name: value.name.trim() || 'Untitled list',
				...(typeof value.listType === 'string' && value.listType
					? { listType: value.listType }
					: {})
			}
		];
	});
}

function toStoredListItems(records: RepoRecord[], did: Did) {
	return records.flatMap((record): StoredListItem[] => {
		const value = record.value as StoredListItemValue;
		if (
			value.$type !== LIST_ITEM_COLLECTION ||
			!isOwnedRecordUri(record.uri, did, LIST_ITEM_COLLECTION)
		) {
			return [];
		}

		return [
			{
				cid: record.cid,
				rkey: parseCanonicalResourceUri(record.uri).rkey,
				value
			}
		];
	});
}

async function loadOwnLists(client: Client, did: Did) {
	return toStoredLists(await loadRepoRecords(client, did, LIST_COLLECTION), did);
}

async function loadMediaListItems(did: Did, media: v.InferOutput<typeof mediaIdentitySchema>) {
	const records: RepoRecord[] = [];
	let cursor: string | undefined;

	do {
		const response = await contrail.get('watch.atmo.listItem.listRecords', {
			params: {
				actor: did,
				creativeWorkType: media.creativeWorkType,
				identifiersTmdbId: String(media.tmdbId),
				cursor,
				limit: 200
			}
		});
		if (!response.ok) {
			error(response.status, 'Could not load your list memberships');
		}

		records.push(...response.data.records);
		cursor = response.data.cursor;
	} while (cursor);

	return toStoredListItems(records, did).filter((item) => isMediaItem(item, media));
}

async function loadMediaListData(
	client: Client,
	did: Did,
	media: v.InferOutput<typeof mediaIdentitySchema>
) {
	const [listRecords, items, reviews] = await Promise.all([
		loadRepoRecords(client, did, LIST_COLLECTION),
		loadMediaListItems(did, media),
		loadMediaReviews(did, media)
	]);

	return { lists: toStoredLists(listRecords, did), items, reviews };
}

/** The person's review records (diary entries) for one title, from the index. */
async function loadMediaReviews(did: Did, media: v.InferOutput<typeof mediaIdentitySchema>) {
	const reviews: StateReview[] = [];
	let cursor: string | undefined;

	do {
		const response = await contrail.get('watch.atmo.review.listRecords', {
			params: {
				actor: did,
				creativeWorkType: media.creativeWorkType,
				identifiersTmdbId: String(media.tmdbId),
				cursor,
				limit: 100
			}
		});
		if (!response.ok) error(response.status, 'Could not load your diary entries');

		reviews.push(
			...response.data.records.flatMap((record) =>
				isOwnedRecordUri(record.uri, did, REVIEW_COLLECTION)
					? [{ uri: record.uri, value: record.value as StateReview['value'] }]
					: []
			)
		);
		cursor = response.data.cursor;
	} while (cursor);

	return reviews;
}

function stateItems(did: Did, items: StoredListItem[]) {
	return items.map((item) => ({
		uri: `at://${did}/${LIST_ITEM_COLLECTION}/${item.rkey}`,
		value: item.value
	}));
}

async function getOwnedList(client: Client, did: Did, uri: string) {
	if (!isOwnedRecordUri(uri, did, LIST_COLLECTION)) error(403, 'You can only use your own lists');
	const parsed = parseCanonicalResourceUri(uri);
	const response = await client.get('com.atproto.repo.getRecord', {
		params: { repo: did, collection: LIST_COLLECTION, rkey: parsed.rkey }
	});
	if (!response.ok) error(response.status, responseMessage(response.data, 'List not found'));

	const value = response.data.value as StoredListValue;
	if (value.$type !== LIST_COLLECTION || typeof value.name !== 'string') {
		error(404, 'List not found');
	}
	return {
		uri,
		name: value.name.trim() || 'Untitled list',
		...(typeof value.listType === 'string' && value.listType ? { listType: value.listType } : {})
	} satisfies StoredList;
}

function isMediaItem(item: StoredListItem, media: v.InferOutput<typeof mediaIdentitySchema>) {
	return (
		item.value.creativeWorkType === media.creativeWorkType &&
		item.value.identifiers?.tmdbId === String(media.tmdbId)
	);
}

async function uploadPoster(client: Client, posterUrl: string) {
	let response: Response;
	try {
		response = await fetch(posterUrl, {
			headers: { accept: 'image/avif,image/webp,image/png,image/jpeg' },
			signal: AbortSignal.timeout(15_000)
		});
	} catch {
		error(502, 'Could not download the poster image');
	}

	if (!response.ok) error(502, 'Could not download the poster image');
	if (!isAllowedPosterUrl(response.url)) error(502, 'The poster image redirected unexpectedly');

	const contentType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
	if (!contentType?.startsWith('image/')) error(422, 'The poster URL did not return an image');

	const declaredSize = Number(response.headers.get('content-length'));
	if (Number.isFinite(declaredSize) && declaredSize > MAX_POSTER_SIZE) {
		error(413, 'The poster image is too large');
	}

	const bytes = await response.arrayBuffer();
	if (bytes.byteLength > MAX_POSTER_SIZE) error(413, 'The poster image is too large');

	const upload = await client.post('com.atproto.repo.uploadBlob', {
		input: new Blob([bytes], { type: contentType })
	});
	if (!upload.ok) {
		error(upload.status, responseMessage(upload.data, 'Could not upload the poster image'));
	}

	return upload.data.blob;
}

async function prepareListItem(
	client: Client,
	media: v.InferOutput<typeof mediaSchema>
): Promise<PreparedListItem> {
	let metadata: PreparedListItem['metadata'];
	try {
		metadata = await getReviewRecordMetadata(media.tmdbId, media.creativeWorkType);
	} catch {
		error(502, 'Could not load the media details needed to update your lists');
	}

	return {
		metadata,
		...(media.posterUrl ? { poster: await uploadPoster(client, media.posterUrl) } : {})
	};
}

async function createList(
	client: Client,
	did: Did,
	name: string,
	description: string,
	listType?: string,
	ordered = false
): Promise<StoredList> {
	const response = await contrail.authenticated(client).post('com.atproto.repo.createRecord', {
		input: {
			repo: did,
			collection: LIST_COLLECTION,
			rkey: createTID(),
			record: {
				$type: LIST_COLLECTION,
				name,
				...(description ? { description } : {}),
				...(listType ? { listType } : {}),
				createdAt: new Date().toISOString(),
				ordered,
				tags: []
			} as ListRecord
		}
	});
	if (!response.ok) {
		error(response.status, responseMessage(response.data, 'Could not create list'));
	}
	if (!isOwnedRecordUri(response.data.uri, did, LIST_COLLECTION)) {
		error(502, 'The list returned an invalid URI');
	}

	return { uri: response.data.uri, name, ...(listType ? { listType } : {}) };
}

async function createListItem(
	client: Client,
	did: Did,
	list: StoredList,
	media: v.InferOutput<typeof mediaSchema>,
	prepared: PreparedListItem
) {
	const { metadata, poster } = prepared;
	const addedAt = new Date().toISOString();
	const record = {
		$type: LIST_ITEM_COLLECTION,
		listUri: list.uri,
		...(list.listType ? { listType: list.listType } : {}),
		identifiers: {
			tmdbId: String(media.tmdbId),
			...(metadata.imdbId ? { imdbId: metadata.imdbId } : {})
		},
		creativeWorkType: media.creativeWorkType,
		title: metadata.title,
		addedAt,
		...(list.listType === 'watched' ? { completedAt: addedAt, status: '#finished' as const } : {}),
		genres: metadata.genres,
		...(poster ? { poster } : {}),
		...(media.posterUrl ? { posterUrl: media.posterUrl } : {}),
		...(backdropUrl(metadata.backdrop, 'original')
			? { backdropUrl: backdropUrl(metadata.backdrop, 'original') }
			: {}),
		...(metadata.releaseDate ? { releaseDate: metadata.releaseDate } : {}),
		...(metadata.mainCredit ? { mainCredit: metadata.mainCredit } : {}),
		...(metadata.mainCreditRole ? { mainCreditRole: metadata.mainCreditRole } : {})
	} as ListItemRecord;

	const response = await contrail.authenticated(client).post('com.atproto.repo.createRecord', {
		input: {
			repo: did,
			collection: LIST_ITEM_COLLECTION,
			rkey: createTID(),
			record
		}
	});
	if (!response.ok) {
		error(response.status, responseMessage(response.data, 'Could not add item to list'));
	}

	return response.data.uri;
}

async function deleteListItems(client: Client, did: Did, items: StoredListItem[]) {
	const authenticated = contrail.authenticated(client);
	for (const item of items) {
		const response = await authenticated.post('com.atproto.repo.deleteRecord', {
			input: {
				repo: did,
				collection: LIST_ITEM_COLLECTION,
				rkey: item.rkey,
				swapRecord: item.cid
			},
			as: null
		});
		if (!response.ok) {
			error(response.status, responseMessage(response.data, 'Could not remove item from list'));
		}
	}
}

export const loadMediaListState = command(mediaIdentitySchema, async (media) => {
	const { client, did } = requireSession();
	const { lists, items, reviews } = await loadMediaListData(client, did, media);
	return toMediaListState(lists, stateItems(did, items), reviews, media.creativeWorkType);
});

export const toggleListMembership = command(
	toggleListMembershipSchema,
	async ({ media, listUri, selected }) => {
		const { client, did } = requireSession();
		const [list, items] = await Promise.all([
			getOwnedList(client, did, listUri),
			loadMediaListItems(did, media)
		]);
		const matchingItems = items.filter(
			(item) => item.value.listUri === list.uri && isMediaItem(item, media)
		);

		if (selected && matchingItems.length === 0) {
			await createListItem(client, did, list, media, await prepareListItem(client, media));
		} else if (!selected && matchingItems.length > 0) {
			await deleteListItems(client, did, matchingItems);
		}

		return { selected };
	}
);

export const createListWithItem = command(
	createListWithItemSchema,
	async ({ media, name, description }) => {
		const { client, did } = requireSession();
		const prepared = await prepareListItem(client, media);
		const list = await createList(client, did, name, description);
		await createListItem(client, did, list, media, prepared);

		return { uri: list.uri, name: list.name, selected: true };
	}
);

export const setWatchedStatus = command(setWatchedSchema, async ({ media, watched }) => {
	const { client, did } = requireSession();
	const { lists, items, reviews } = await loadMediaListData(client, did, media);
	const watchedLists = lists.filter((list) => isWatchedList(list, media.creativeWorkType));
	const watchedListUris = new Set(watchedLists.map((list) => list.uri));
	const matchingItems = items.filter(
		(item) =>
			watchedListUris.has(item.value.listUri as CanonicalResourceUri) && isMediaItem(item, media)
	);

	if (!watched) {
		// Like Letterboxd: a title with diary entries stays watched until they are deleted.
		const entries = diaryEntries(lists, stateItems(did, items), reviews, media.creativeWorkType);
		if (entries.length > 0) {
			error(
				409,
				entries.length === 1
					? 'Delete the diary entry for this first.'
					: 'Delete the diary entries for this first.'
			);
		}
		await deleteListItems(client, did, matchingItems);
	} else if (matchingItems.length === 0) {
		const list = await findOrCreateList({
			known: lists,
			load: () => loadOwnLists(client, did),
			pick: (candidates) => {
				const watchedLists = oldestFirst(
					candidates.filter((candidate) => isWatchedList(candidate, media.creativeWorkType))
				);
				return (
					watchedLists.find((candidate) => candidate.listType === 'watched') ?? watchedLists[0]
				);
			},
			create: () =>
				createList(client, did, defaultWatchedListName(media.creativeWorkType), '', 'watched')
		});
		await createListItem(client, did, list, media, await prepareListItem(client, media));
	}

	return { watched };
});

/**
 * Adds a title to or removes it from one of the lists with their own toggle,
 * creating the list on first use.
 */
async function setSpecialListStatus(
	media: v.InferOutput<typeof mediaSchema>,
	selected: boolean,
	matches: (lists: StoredList[]) => StoredList[],
	pick: (lists: StoredList[]) => StoredList | undefined,
	create: { name: string; listType: string }
) {
	const { client, did } = requireSession();
	const [listRecords, items] = await Promise.all([
		loadRepoRecords(client, did, LIST_COLLECTION),
		loadMediaListItems(did, media)
	]);
	const lists = toStoredLists(listRecords, did);
	const uris = new Set(matches(lists).map((list) => list.uri as string));
	const matchingItems = items.filter((item) => uris.has(item.value.listUri as string));

	if (selected && matchingItems.length === 0) {
		const prepared = await prepareListItem(client, media);
		const list = await findOrCreateList({
			known: lists,
			load: () => loadOwnLists(client, did),
			pick: (candidates) => pick(oldestFirst(candidates)),
			create: () => createList(client, did, create.name, '', create.listType)
		});
		await createListItem(client, did, list, media, prepared);
	} else if (!selected && matchingItems.length > 0) {
		await deleteListItems(client, did, matchingItems);
	}

	return { selected };
}

/** The person's watchlist (popfeed's `movie_watchlist`/`tv_show_watchlist`). */
export const setWatchlistStatus = command(setStatusSchema, ({ media, selected }) =>
	setSpecialListStatus(
		media,
		selected,
		(lists) => watchlistsFor(lists, media.creativeWorkType),
		(lists) => pickWatchlist(lists, media.creativeWorkType),
		{
			name: defaultWatchlistName(media.creativeWorkType),
			listType: watchlistType(media.creativeWorkType)
		}
	)
);

/**
 * The person's Liked list (`listType: "liked"`), created on first use. With
 * several (two tabs, a heart pressed during an import), the oldest.
 */
async function ensureLikedList(client: Client, did: Did, lists?: StoredList[]) {
	return findOrCreateList({
		known: lists,
		load: () => loadOwnLists(client, did),
		pick: (candidates) => oldestFirst(candidates).find(isLikedList),
		create: () => createList(client, did, LIKED_LIST_NAME, '', LIKED_LIST_TYPE)
	});
}

/**
 * Likes or unlikes a title: adds it to the Liked list (creating the list on
 * first use) or removes it from every Liked list.
 */
export const setLikedStatus = command(setLikedSchema, async ({ media, liked }) => {
	const { client, did } = requireSession();
	const { lists, items } = await loadMediaListData(client, did, media);
	const likedListUris = new Set(lists.filter(isLikedList).map((list) => list.uri));
	const matchingItems = items.filter(
		(item) =>
			likedListUris.has(item.value.listUri as CanonicalResourceUri) && isMediaItem(item, media)
	);

	if (liked && matchingItems.length === 0) {
		const list = await ensureLikedList(client, did, lists);
		await createListItem(client, did, list, media, await prepareListItem(client, media));
	} else if (!liked && matchingItems.length > 0) {
		await deleteListItems(client, did, matchingItems);
	}

	return { liked };
});

async function loadListItems(did: Did, listUri: CanonicalResourceUri) {
	const records: ListItemRecords.Record[] = [];
	let cursor: string | undefined;

	do {
		const response = await contrail.get('watch.atmo.listItem.listRecords', {
			params: { actor: did, listUri, cursor, limit: 200 }
		});
		if (!response.ok) error(response.status, 'Could not load your favorites');

		records.push(...response.data.records);
		cursor = response.data.cursor;
	} while (cursor);

	return records;
}

/**
 * Sets the first four items of the person's ordered favorites list
 * (`listType: "favorites"`), creating the list when they have none.
 */
export const saveFavorites = command(saveFavoritesSchema, async ({ items }) => {
	const { client, did } = requireSession();
	const listRecords = await loadRepoRecords(client, did, LIST_COLLECTION);
	const existing = pickFavoritesList(
		listRecords.filter((record): record is RepoRecord & { uri: CanonicalResourceUri } =>
			isOwnedRecordUri(record.uri, did, LIST_COLLECTION)
		)
	);
	let list: StoredList;
	let listValue: StoredListValue;
	let listCid: string | undefined;
	if (existing) {
		listValue = existing.value as StoredListValue;
		listCid = existing.cid;
		list = {
			uri: existing.uri,
			name: typeof listValue.name === 'string' ? listValue.name : FAVORITES_LIST_NAME,
			listType: typeof listValue.listType === 'string' ? listValue.listType : FAVORITES_LIST_TYPE
		};
	} else {
		// The favourites are the newest favorites list (`pickFavoritesList`, as on the profile).
		list = await findOrCreateList({
			load: () => loadOwnLists(client, did),
			pick: (candidates) =>
				pickFavoritesList(candidates.map((candidate) => ({ ...candidate, value: candidate }))),
			create: () => createList(client, did, FAVORITES_LIST_NAME, '', FAVORITES_LIST_TYPE, true)
		});
		const created = await client.get('com.atproto.repo.getRecord', {
			params: {
				repo: did,
				collection: LIST_COLLECTION,
				rkey: parseCanonicalResourceUri(list.uri).rkey
			}
		});
		if (!created.ok) error(created.status, 'Could not load your favorites');
		listValue = created.data.value as StoredListValue;
		listCid = created.data.cid;
	}

	const previousOrder = Array.isArray(listValue.itemOrder)
		? (listValue.itemOrder as string[])
		: undefined;
	const currentRecords = orderListItems(await loadListItems(did, list.uri), previousOrder);
	const current = currentRecords.flatMap((record) => {
		const tmdbId = Number(record.value.identifiers?.tmdbId);
		const type = record.value.creativeWorkType;
		return (type === 'movie' || type === 'tv_show') && Number.isSafeInteger(tmdbId) && tmdbId > 0
			? [{ uri: record.uri, creativeWorkType: type, tmdbId }]
			: [];
	});
	const plan = planFavorites(current, items);

	// Only new titles need metadata and a poster upload.
	const additions = plan.create.map((media) =>
		items.find(
			(item) => item.creativeWorkType === media.creativeWorkType && item.tmdbId === media.tmdbId
		)!
	);
	const prepared = await Promise.all(additions.map((media) => prepareListItem(client, media)));
	const created: string[] = [];
	for (const [index, media] of additions.entries()) {
		created.push(await createListItem(client, did, list, media, prepared[index]));
	}
	// Items this code doesn't manage (books, games, ...) keep their order after the films.
	const itemOrder = mergeItemOrder(
		plan.order.map((uri) => uri ?? created.shift() ?? '').filter(Boolean),
		current.map((item) => item.uri),
		[...(previousOrder ?? []), ...currentRecords.map((record) => record.uri)]
	);

	const putResponse = await contrail.authenticated(client).post('com.atproto.repo.putRecord', {
		input: {
			repo: did,
			collection: LIST_COLLECTION,
			rkey: parseCanonicalResourceUri(list.uri).rkey,
			record: { ...listValue, $type: LIST_COLLECTION, ordered: true, itemOrder } as ListRecord,
			...(listCid ? { swapRecord: listCid } : {})
		}
	});
	if (!putResponse.ok) {
		error(putResponse.status, responseMessage(putResponse.data, 'Could not save your favorites'));
	}

	const removed = new Set(plan.remove);
	await deleteListItems(
		client,
		did,
		currentRecords
			.filter((record) => removed.has(record.uri))
			.map((record) => ({
				cid: record.cid,
				rkey: parseCanonicalResourceUri(record.uri as CanonicalResourceUri).rkey,
				value: record.value as StoredListItemValue
			}))
	);

	return { uri: list.uri };
});
