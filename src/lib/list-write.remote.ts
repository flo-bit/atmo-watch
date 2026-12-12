import {
	backdropUrl,
	buildListItemRecord,
	planWatchlist,
	mediaIdentityOf,
	mediaKey,
	recordPoster,
	defaultWatchedListName,
	isWatchedList,
	FAVORITE_SLOTS,
	FAVORITES_LIST_NAME,
	FAVORITES_LIST_TYPE,
	mergeItemOrder,
	pickFavoritesList,
	planFavorites
} from '@atmo-dev/kit/watch-data';
import { command } from '$app/server';
import { requireViewer } from '$lib/server/watch-viewer';
import { error } from '@sveltejs/kit';
import { createTID } from '@svelte-atproto/oauth/helper';
import type { Client } from '@atcute/client';
import { isCanonicalResourceUri, parseCanonicalResourceUri } from '@atcute/lexicons';
import type { CanonicalResourceUri, Did, Nsid } from '@atcute/lexicons';
import * as v from 'valibot';
import { contrail } from '$lib/contrail-client.server';
import type { Main as ListRecord } from '$lib/contrail/types/types/social/popfeed/feed/list';
import type { Main as ListItemRecord } from '$lib/contrail/types/types/social/popfeed/feed/listItem';
import { isLikedList, LIKED_LIST_NAME, LIKED_LIST_TYPE } from '$lib/liked';
import { orderListItems } from '$lib/lists.server';
import {
	diaryEntries,
	toMediaListState,
	type MediaListState,
	type StateReview
} from '$lib/server/media-state';
import { assertTarget, disposableItem, readWatch, withWatchWriter } from '$lib/server/watch-writes';
import {
	identitySchema as mediaIdentitySchema,
	mediaSchema,
	refSchema,
	uploadPoster
} from '$lib/server/watch-media';
import { findOrCreateList, oldestFirst } from '$lib/server/find-or-create-list';
import { getReviewRecordMetadata } from '$lib/tmdb.server';

const LIST_COLLECTION = 'social.popfeed.feed.list';
const LIST_ITEM_COLLECTION = 'social.popfeed.feed.listItem';
const REVIEW_COLLECTION = 'social.popfeed.feed.review';

const listUriSchema = v.pipe(
	v.string(),
	v.maxLength(500),
	v.check((value: string) => {
		if (!isCanonicalResourceUri(value)) return false;
		return parseCanonicalResourceUri(value).collection === LIST_COLLECTION;
	}, 'Invalid list URI')
);

const toggleListMembershipSchema = v.object({
	expectedDid: v.string(),
	media: mediaSchema,
	listUri: listUriSchema,
	selected: v.boolean()
});

const createListWithItemSchema = v.object({
	expectedDid: v.string(),
	media: mediaSchema,
	name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100)),
	description: v.pipe(v.string(), v.trim(), v.maxLength(500))
});

const saveFavoritesSchema = v.object({
	expectedDid: v.string(),
	expected: v.object({
		list: v.nullable(refSchema),
		visible: v.pipe(
			v.array(v.object({ ...refSchema.entries, ...mediaIdentitySchema.entries })),
			v.maxLength(FAVORITE_SLOTS)
		)
	}),
	items: v.pipe(v.array(mediaSchema), v.maxLength(FAVORITE_SLOTS))
});

const setWatchedSchema = v.object({
	expectedDid: v.string(),
	media: mediaSchema,
	watched: v.boolean()
});

const setLikedSchema = v.object({
	expectedDid: v.string(),
	media: mediaSchema,
	liked: v.boolean()
});

const setStatusSchema = v.object({
	expectedDid: v.string(),
	media: mediaSchema,
	expected: v.pipe(v.array(refSchema), v.maxLength(100)),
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
					? [{ uri: record.uri, cid: record.cid, value: record.value as StateReview['value'] }]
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
		cid: item.cid,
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

async function prepareListItem(
	client: Client,
	media: v.InferOutput<typeof mediaSchema>,
	signal?: AbortSignal
): Promise<PreparedListItem> {
	let metadata: PreparedListItem['metadata'];
	try {
		metadata = await getReviewRecordMetadata(media.tmdbId, media.creativeWorkType);
	} catch {
		error(502, 'Could not load the media details needed to update your lists');
	}

	return {
		metadata,
		...(media.posterUrl ? { poster: await uploadPoster(client, media.posterUrl, signal) } : {})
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

function snapshotState(
	{ lists, items, reviews }: Awaited<ReturnType<typeof readWatch>>,
	media: v.InferOutput<typeof mediaIdentitySchema>
) {
	return toMediaListState(
		lists.map(({ uri, value }) => ({ uri, name: value.name.trim(), listType: value.listType })),
		items,
		reviews,
		media.creativeWorkType
	);
}

export const loadMediaListState = command(
	v.object({ ...mediaIdentitySchema.entries, authoritative: v.optional(v.boolean()) }),
	async ({ authoritative, ...media }) => {
		const { client, did } = requireViewer();
		if (authoritative)
			return snapshotState(await readWatch(client, did, { media, reviews: true }), media);
		const { lists, items, reviews } = await loadMediaListData(client, did, media);
		return toMediaListState(lists, stateItems(did, items), reviews, media.creativeWorkType);
	}
);

export const toggleListMembership = command(
	toggleListMembershipSchema,
	async ({ expectedDid, media, listUri, selected }) => {
		const { client, did } = requireViewer(expectedDid);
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
	async ({ expectedDid, media, name, description }) => {
		const { client, did } = requireViewer(expectedDid);
		const prepared = await prepareListItem(client, media);
		const list = await createList(client, did, name, description);
		await createListItem(client, did, list, media, prepared);

		return { uri: list.uri, name: list.name, selected: true };
	}
);

export const setWatchedStatus = command(
	setWatchedSchema,
	async ({ expectedDid, media, watched }) => {
		const { client, did } = requireViewer(expectedDid);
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
	}
);

/** The person's watchlist (popfeed's `movie_watchlist`/`tv_show_watchlist`). */
export const setWatchlistStatus = command(
	setStatusSchema,
	async ({ expectedDid, media, selected, expected }) => {
		const { client, did } = requireViewer(expectedDid);
		return withWatchWriter(client, did, { media }, async (snapshot) => {
			const { lists, items, save, remove, signal } = snapshot;
			const plan = planWatchlist({ did, media, lists, items, selected, now: Date.now() });
			if (plan.kind === 'conflict')
				error(409, 'This entry has extra details. Manage it in the app where you added it.');
			if (plan.kind === 'remove') {
				if (plan.items.length !== expected.length)
					error(409, 'Your watchlist changed. Reload before editing.');
				for (const item of plan.items)
					assertTarget(expected.find((e) => e.uri === item.uri) ?? null, item);
				remove(plan.items);
			}
			if (plan.kind === 'add' || plan.kind === 'create') {
				const prepared = await prepareListItem(client, media, signal);
				const listUri = plan.kind === 'create' ? save(plan.record).uri : plan.list.uri;
				const listType = plan.kind === 'create' ? plan.record.listType : plan.list.value.listType;
				const ref = save(
					buildListItemRecord({
						media,
						...prepared,
						listUri,
						listType,
						addedAt: new Date().toISOString()
					})
				);
				return { selected, targets: [ref] };
			}
			if (plan.kind === 'none' && selected)
				return { selected, targets: snapshotState(snapshot, media).watchlistTargets ?? [] };
			return { selected, targets: [] };
		});
	}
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
export const setLikedStatus = command(setLikedSchema, async ({ expectedDid, media, liked }) => {
	const { client, did } = requireViewer(expectedDid);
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

function favoriteState({ lists, items }: Awaited<ReturnType<typeof readWatch>>) {
	const list = pickFavoritesList(lists);
	const records = orderListItems(items, list?.value.itemOrder);
	const current = records.flatMap(({ uri, cid, value }) => {
		const media = mediaIdentityOf(value);
		return media ? [{ uri, cid, ...media }] : [];
	});
	const seen = new Set<string>();
	const visible = current
		.filter((item) => {
			const key = mediaKey(item);
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		})
		.slice(0, FAVORITE_SLOTS);
	return { list, records, current, visible };
}

// Open on an authoritative view, not the profile's potentially stale four cards.
export const loadFavoriteDraft = command(async () => {
	const { client, did } = requireViewer();
	const { list, records, visible } = favoriteState(await readWatch(client, did, 'favorites'));
	const items = visible.map(({ uri, creativeWorkType, tmdbId }) => {
		const { value } = records.find((record) => record.uri === uri)!;
		return {
			creativeWorkType,
			tmdbId,
			title: value.title ?? '',
			poster: recordPoster(did, value)
		};
	});
	return { expected: { list: list ? { uri: list.uri, cid: list.cid } : null, visible }, items };
});

export const saveFavorites = command(
	saveFavoritesSchema,
	async ({ expectedDid, items, expected }) => {
		const { client, did } = requireViewer(expectedDid);
		return withWatchWriter(client, did, 'favorites', async (snapshot) => {
			const { list, records, current, visible } = favoriteState(snapshot);
			assertTarget(expected.list, list);
			if (
				expected.visible.length !== visible.length ||
				visible.some((entry, i) => {
					const before = expected.visible[i];
					return (
						entry.uri !== before.uri ||
						entry.cid !== before.cid ||
						mediaKey(entry) !== mediaKey(before)
					);
				})
			)
				error(409, 'Your favorites changed. Reopen the editor before saving.');
			const plan = planFavorites(current, items);
			const removed = new Set(plan.remove);
			const removals = records.filter((record) => removed.has(record.uri));
			if (removals.some((record) => !disposableItem(record.value)))
				error(409, 'A favorite has extra details. Manage it in the app where you added it.');
			const key = list ? undefined : createTID();
			const listUri = list?.uri ?? `at://${did}/${LIST_COLLECTION}/${key}`;
			const additions = plan.create.map((media) =>
				items.find((item) => mediaKey(item) === mediaKey(media))!
			);
			const prepared = await Promise.all(
				additions.map((media) => prepareListItem(client, media, snapshot.signal))
			);
			const addedAt = new Date().toISOString();
			const created = additions.map(
				(media, i) =>
					snapshot.save(
						buildListItemRecord({
							media,
							...prepared[i],
							listUri,
							listType: FAVORITES_LIST_TYPE,
							addedAt
						})
					).uri
			);
			const itemOrder = mergeItemOrder(
				plan.order.map((uri) => uri ?? created.shift()!),
				current.map((item) => item.uri),
				[...(list?.value.itemOrder ?? []), ...records.map((item) => item.uri)]
			);
			const value = list?.value ?? {
				$type: LIST_COLLECTION,
				name: FAVORITES_LIST_NAME,
				listType: FAVORITES_LIST_TYPE,
				createdAt: addedAt,
				tags: []
			};
			snapshot.save({ ...value, ordered: true, itemOrder }, list, key);
			snapshot.remove(removals);
			return { uri: listUri };
		});
	}
);
