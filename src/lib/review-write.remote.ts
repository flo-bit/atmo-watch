import { command, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { createTID } from '@svelte-atproto/oauth/helper';
import type { Client } from '@atcute/client';
import { isCanonicalResourceUri, parseCanonicalResourceUri } from '@atcute/lexicons';
import type { CanonicalResourceUri, Did } from '@atcute/lexicons';
import * as v from 'valibot';
import { contrail } from '$lib/contrail-client.server';
import type { Main as ListRecord } from '$lib/contrail/types/types/social/popfeed/feed/list';
import type { Main as ListItemRecord } from '$lib/contrail/types/types/social/popfeed/feed/listItem';
import {
	createdAtToWatchedDate,
	isAllowedWatchedDate,
	isCalendarDate,
	isSameWatchedDay,
	REVIEW_MAX_BYTES,
	reviewTextLimit,
	watchedDateToCreatedAt
} from '$lib/diary';
import { isWatchedList } from '@atmo-dev/kit/watch-data';
import {
	buildReviewRecord,
	buildListItemRecord,
	isWatchedMarker,
	logKind,
	watchedItemDates,
	LIST_COLLECTION,
	LIST_ITEM_COLLECTION,
	REVIEW_COLLECTION
} from '$lib/server/log-records';
import { isLikedList } from '$lib/liked';
import { diaryEntries, latestRated } from '$lib/server/media-state';
import { getReviewRecordMetadata } from '$lib/tmdb.server';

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

const entryUriSchema = v.pipe(
	v.string(),
	v.maxLength(500),
	v.check((value: string) => isCanonicalResourceUri(value), 'Invalid entry')
);

const saveLogSchema = v.object({
	media: mediaSchema,
	/** Edit this review or watched-list item instead of logging a new watch. */
	entryUri: v.optional(entryUriSchema),
	/** `YYYY-MM-DD`, the day it was watched. */
	watchedDate: v.pipe(v.string(), v.check(isCalendarDate, 'Invalid date')),
	/** 0 = no rating. */
	rating: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(10)),
	// Up to the lexicon's limit here; saveLog applies `reviewTextLimit`.
	text: v.pipe(v.string(), v.trim(), v.maxLength(REVIEW_MAX_BYTES)),
	containsSpoilers: v.boolean(),
	isRevisit: v.boolean()
});

type StoredReviewValue = {
	$type?: unknown;
	identifiers?: { tmdbId?: unknown; [key: string]: unknown };
	creativeWorkType?: unknown;
	rating?: unknown;
	text?: unknown;
	containsSpoilers?: unknown;
	createdAt?: unknown;
	poster?: unknown;
	posterUrl?: unknown;
	backdropUrl?: unknown;
	facets?: unknown;
	genres?: unknown;
	isRevisit?: unknown;
	mainCredit?: unknown;
	mainCreditRole?: unknown;
	releaseDate?: unknown;
	tags?: unknown;
	[key: string]: unknown;
};

type WatchedList = {
	uri: CanonicalResourceUri;
	listType?: string;
};

type MediaRecordMetadata = Awaited<ReturnType<typeof getReviewRecordMetadata>>;

function responseMessage(data: unknown, fallback: string) {
	if (data && typeof data === 'object' && 'message' in data && typeof data.message === 'string') {
		return data.message;
	}
	return fallback;
}

function requireSession() {
	const { locals } = getRequestEvent();
	if (!locals.client || !locals.did) error(401, 'Log in to log a watch');
	return { client: locals.client, did: locals.did };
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

async function findWatchedList(
	client: Client,
	did: Did,
	name: string
): Promise<WatchedList | null> {
	let cursor: string | undefined;

	do {
		const response = await client.get('com.atproto.repo.listRecords', {
			params: {
				repo: did,
				collection: LIST_COLLECTION,
				cursor,
				limit: 100,
				reverse: true
			}
		});
		if (!response.ok) {
			error(response.status, responseMessage(response.data, 'Could not load your lists'));
		}

		for (const record of response.data.records) {
			const value = record.value as { $type?: unknown; name?: unknown; listType?: unknown };
			if (
				value.$type !== LIST_COLLECTION ||
				typeof value.name !== 'string' ||
				value.name.trim() !== name ||
				!isCanonicalResourceUri(record.uri)
			) {
				continue;
			}

			const parsed = parseCanonicalResourceUri(record.uri);
			if (parsed.repo !== did || parsed.collection !== LIST_COLLECTION) continue;

			return {
				uri: record.uri,
				...(typeof value.listType === 'string' && value.listType
					? { listType: value.listType }
					: {})
			};
		}

		cursor = response.data.cursor;
	} while (cursor);

	return null;
}

type StoredWatchedItem = { rkey: string; cid: string; value: Record<string, unknown> };

async function findListItems(
	client: Client,
	did: Did,
	listUri: CanonicalResourceUri,
	media: v.InferOutput<typeof mediaIdentitySchema>
) {
	const items: StoredWatchedItem[] = [];
	let cursor: string | undefined;

	do {
		const response = await client.get('com.atproto.repo.listRecords', {
			params: {
				repo: did,
				collection: LIST_ITEM_COLLECTION,
				cursor,
				limit: 100,
				reverse: true
			}
		});
		if (!response.ok) {
			error(response.status, responseMessage(response.data, 'Could not load your list items'));
		}

		for (const record of response.data.records) {
			const value = record.value as {
				$type?: unknown;
				listUri?: unknown;
				creativeWorkType?: unknown;
				identifiers?: { tmdbId?: unknown };
			};
			if (
				value.$type === LIST_ITEM_COLLECTION &&
				value.listUri === listUri &&
				value.creativeWorkType === media.creativeWorkType &&
				value.identifiers?.tmdbId === String(media.tmdbId) &&
				isCanonicalResourceUri(record.uri)
			) {
				items.push({
					rkey: parseCanonicalResourceUri(record.uri).rkey,
					cid: record.cid,
					value: value as Record<string, unknown>
				});
			}
		}

		cursor = response.data.cursor;
	} while (cursor);

	return items;
}

async function createWatchedList(client: Client, did: Did, name: string): Promise<WatchedList> {
	const response = await contrail.authenticated(client).post('com.atproto.repo.createRecord', {
		input: {
			repo: did,
			collection: LIST_COLLECTION,
			rkey: createTID(),
			record: {
				$type: LIST_COLLECTION,
				name,
				listType: 'watched',
				createdAt: new Date().toISOString(),
				ordered: false,
				tags: []
			} as ListRecord
		}
	});
	if (!response.ok) {
		error(response.status, responseMessage(response.data, 'Could not create watched list'));
	}
	if (!isCanonicalResourceUri(response.data.uri)) error(502, 'The list returned an invalid URI');

	const parsed = parseCanonicalResourceUri(response.data.uri);
	if (parsed.repo !== did || parsed.collection !== LIST_COLLECTION) {
		error(502, 'The list returned an invalid URI');
	}

	return { uri: response.data.uri, listType: 'watched' };
}

async function addToWatchedList({
	client,
	did,
	media,
	metadata,
	poster,
	watchedAt,
	always = false
}: {
	client: Client;
	did: Did;
	media: v.InferOutput<typeof mediaSchema>;
	metadata: MediaRecordMetadata;
	poster: unknown;
	/** When it was watched; `completedAt` of the list item. */
	watchedAt: string;
	/** Log an unrated watch: always add an item, even when the title is already in the list. */
	always?: boolean;
}) {
	const listName = media.creativeWorkType === 'movie' ? 'Watched Movies' : 'Watched Shows';
	let list = await findWatchedList(client, did, listName);
	const existing = list ? await findListItems(client, did, list.uri, media) : [];
	if (!always && existing.length > 0) return null;

	list ??= await createWatchedList(client, did, listName);
	const record = buildListItemRecord({
		listUri: list.uri,
		listType: list.listType,
		media,
		metadata,
		poster,
		...watchedItemDates(watchedAt, always ? 'log' : 'marker')
	});

	const response = await contrail.authenticated(client).post('com.atproto.repo.createRecord', {
		input: {
			repo: did,
			collection: LIST_ITEM_COLLECTION,
			rkey: createTID(),
			record
		}
	});
	if (!response.ok) {
		error(response.status, responseMessage(response.data, 'Could not mark as watched'));
	}

	if (always) {
		// The new entry replaces a plain "watched" marker, so the diary lists the watch once.
		for (const marker of existing.filter((item) => isWatchedMarker(item.value))) {
			await contrail.authenticated(client).post('com.atproto.repo.deleteRecord', {
				input: {
					repo: did,
					collection: LIST_ITEM_COLLECTION,
					rkey: marker.rkey,
					swapRecord: marker.cid
				},
				as: null
			});
		}
	}

	return response.data.uri;
}

async function loadMetadata(media: v.InferOutput<typeof mediaIdentitySchema>) {
	try {
		return await getReviewRecordMetadata(media.tmdbId, media.creativeWorkType);
	} catch {
		error(502, 'Could not load the media details needed to save this entry');
	}
}

/** Whether the person already logged this title (any review or watched entry). */
async function hasPreviousLog(did: Did, media: v.InferOutput<typeof mediaIdentitySchema>) {
	const params = {
		actor: did,
		creativeWorkType: media.creativeWorkType,
		identifiersTmdbId: String(media.tmdbId),
		limit: 1
	};
	const [reviews, items] = await Promise.all([
		contrail.get('watch.atmo.review.listRecords', { params }),
		contrail.get('watch.atmo.listItem.listRecords', {
			params: { ...params, limit: 100, hydrateList: true }
		})
	]);
	if (reviews.ok && reviews.data.records.length > 0) return true;
	if (!items.ok) return false;
	return items.data.records.some(
		(item) =>
			item.list?.value &&
			isWatchedList(
				{ name: item.list.value.name.trim(), listType: item.list.value.listType },
				media.creativeWorkType
			)
	);
}

type OwnedEntry =
	| { kind: 'review'; rkey: string; cid: string; value: StoredReviewValue }
	| { kind: 'watched'; rkey: string; cid: string; value: Record<string, unknown> };

async function getOwnedEntry(client: Client, did: Did, uri: string): Promise<OwnedEntry> {
	if (!isCanonicalResourceUri(uri)) error(400, 'Invalid entry');
	const parsed = parseCanonicalResourceUri(uri);
	if (parsed.repo !== did) error(403, 'You can only change your own entries');
	if (parsed.collection !== REVIEW_COLLECTION && parsed.collection !== LIST_ITEM_COLLECTION) {
		error(400, 'Invalid entry');
	}

	const response = await client.get('com.atproto.repo.getRecord', {
		params: { repo: did, collection: parsed.collection, rkey: parsed.rkey }
	});
	if (!response.ok || !response.data.cid) error(404, 'Entry not found');
	const value = response.data.value as Record<string, unknown>;
	if (value.$type !== parsed.collection) error(404, 'Entry not found');

	return parsed.collection === REVIEW_COLLECTION
		? { kind: 'review', rkey: parsed.rkey, cid: response.data.cid, value }
		: { kind: 'watched', rkey: parsed.rkey, cid: response.data.cid, value };
}

function entryMatchesMedia(entry: OwnedEntry, media: v.InferOutput<typeof mediaIdentitySchema>) {
	const identifiers = entry.value.identifiers as { tmdbId?: unknown } | undefined;
	return (
		entry.value.creativeWorkType === media.creativeWorkType &&
		identifiers?.tmdbId === String(media.tmdbId)
	);
}

function toDraft(entry: OwnedEntry) {
	const value = entry.value;
	const watchedAt =
		entry.kind === 'review'
			? value.createdAt
			: typeof value.completedAt === 'string'
				? value.completedAt
				: value.addedAt;
	const rating =
		typeof value.rating === 'number' &&
		Number.isInteger(value.rating) &&
		value.rating >= 0 &&
		value.rating <= 10
			? value.rating
			: 0;
	return {
		kind: entry.kind,
		watchedDate: createdAtToWatchedDate(typeof watchedAt === 'string' ? watchedAt : null),
		rating: entry.kind === 'review' ? rating : 0,
		text: entry.kind === 'review' && typeof value.text === 'string' ? value.text : '',
		containsSpoilers: entry.kind === 'review' && value.containsSpoilers === true,
		isRevisit: entry.kind === 'review' && value.isRevisit === true
	};
}

/** Whether the title is in the person's Liked list (the heart). */
async function isLiked(client: Client, did: Did, media: v.InferOutput<typeof mediaIdentitySchema>) {
	const [lists, items] = await Promise.all([
		loadOwnLists(client, did),
		contrail.get('watch.atmo.listItem.listRecords', {
			params: {
				actor: did,
				creativeWorkType: media.creativeWorkType,
				identifiersTmdbId: String(media.tmdbId),
				limit: 100
			}
		})
	]);
	const likedUris = new Set(lists.filter(isLikedList).map((list) => list.uri));
	return items.ok && items.data.records.some((item) => likedUris.has(item.value.listUri));
}

export const loadLogDraft = command(
	v.object({ media: mediaIdentitySchema, entryUri: v.optional(entryUriSchema) }),
	async ({ media, entryUri }) => {
		const { client, did } = requireSession();
		if (entryUri) {
			const [entry, liked] = await Promise.all([
				getOwnedEntry(client, did, entryUri),
				isLiked(client, did, media)
			]);
			if (!entryMatchesMedia(entry, media)) error(400, 'This entry is for another title');
			return { previouslyLogged: true, liked, entry: toDraft(entry) };
		}

		const [previouslyLogged, liked] = await Promise.all([
			hasPreviousLog(did, media),
			isLiked(client, did, media)
		]);
		return { previouslyLogged, liked, entry: null };
	}
);

async function deleteEntry(client: Client, did: Did, entry: OwnedEntry, fallback: string) {
	const response = await contrail.authenticated(client).post('com.atproto.repo.deleteRecord', {
		input: {
			repo: did,
			collection: entry.kind === 'review' ? REVIEW_COLLECTION : LIST_ITEM_COLLECTION,
			rkey: entry.rkey,
			swapRecord: entry.cid
		},
		as: null
	});
	if (!response.ok) error(response.status, responseMessage(response.data, fallback));
}

export const saveLog = command(saveLogSchema, async ({ media, entryUri, ...input }) => {
	const { client, did } = requireSession();
	return writeLog(client, did, media, entryUri, input);
});

async function writeLog(
	client: Client,
	did: Did,
	media: v.InferOutput<typeof mediaSchema>,
	entryUri: string | undefined,
	input: Omit<v.InferOutput<typeof saveLogSchema>, 'media' | 'entryUri'>
) {
	const now = Date.now();
	if (!isAllowedWatchedDate(input.watchedDate, now)) {
		error(400, 'Pick a date that is not in the future');
	}

	const existing = entryUri ? await getOwnedEntry(client, did, entryUri) : null;
	if (existing && !entryMatchesMedia(existing, media)) {
		error(400, 'This entry is for another title');
	}

	const existingText =
		existing?.kind === 'review' && typeof existing.value.text === 'string'
			? existing.value.text
			: undefined;
	const textLimit = reviewTextLimit(existingText);
	if (input.text.length > textLimit) {
		error(400, `Reviews can be up to ${textLimit.toLocaleString('en-US')} characters`);
	}
	if (new TextEncoder().encode(input.text).length > REVIEW_MAX_BYTES) {
		error(400, 'This review is too long');
	}

	const kind = logKind(input);
	if (existing?.kind === 'review' && kind === 'watched') {
		error(400, 'Add a rating or a review, or delete this entry');
	}

	// Keep the stored time when the day did not change, so edits do not reorder entries.
	const previousTime =
		existing?.kind === 'review'
			? existing.value.createdAt
			: (existing?.value.completedAt ?? existing?.value.addedAt);
	const watchedAt =
		typeof previousTime === 'string' && isSameWatchedDay(previousTime, input.watchedDate)
			? previousTime
			: watchedDateToCreatedAt(input.watchedDate, now);

	const metadata = await loadMetadata(media);
	const authenticated = contrail.authenticated(client);
	const existingPoster = existing?.value.poster;
	const poster =
		media.posterUrl && (!existingPoster || existing?.value.posterUrl !== media.posterUrl)
			? await uploadPoster(client, media.posterUrl)
			: existingPoster;

	if (kind === 'watched') {
		if (existing?.kind === 'watched') {
			const response = await authenticated.post('com.atproto.repo.putRecord', {
				input: {
					repo: did,
					collection: LIST_ITEM_COLLECTION,
					rkey: existing.rkey,
					record: { ...existing.value, completedAt: watchedAt } as ListItemRecord,
					swapRecord: existing.cid
				}
			});
			if (!response.ok) {
				error(response.status, responseMessage(response.data, 'Could not save this entry'));
			}
			return { uri: response.data.uri, kind };
		}

		const uri = await addToWatchedList({
			client,
			did,
			media,
			metadata,
			poster,
			watchedAt,
			always: true
		});
		return { uri, kind };
	}

	const record = buildReviewRecord({
		existing: existing?.kind === 'review' ? existing.value : undefined,
		media,
		metadata,
		poster,
		log: {
			createdAt: watchedAt,
			rating: input.rating,
			text: input.text,
			containsSpoilers: input.containsSpoilers,
			isRevisit: input.isRevisit
		}
	});

	const response =
		existing?.kind === 'review'
			? await authenticated.post('com.atproto.repo.putRecord', {
					input: {
						repo: did,
						collection: REVIEW_COLLECTION,
						rkey: existing.rkey,
						record,
						swapRecord: existing.cid
					}
				})
			: await authenticated.post('com.atproto.repo.createRecord', {
					input: {
						repo: did,
						collection: REVIEW_COLLECTION,
						rkey: createTID(),
						record
					}
				});
	if (!response.ok) {
		error(response.status, responseMessage(response.data, 'Could not save this entry'));
	}

	if (existing?.kind === 'watched') {
		// The unrated entry is now a review; remove it so the watch is listed once.
		await deleteEntry(client, did, existing, 'Could not update this entry');
	} else if (!existing) {
		// A logged title counts as watched; this keeps popfeed's watched list in sync.
		await addToWatchedList({ client, did, media, metadata, poster, watchedAt });
	}

	return { uri: response.data.uri, kind };
}

export const deleteLog = command(v.object({ entryUri: entryUriSchema }), async ({ entryUri }) => {
	const { client, did } = requireSession();
	const entry = await getOwnedEntry(client, did, entryUri);
	await deleteEntry(client, did, entry, 'Could not delete this entry');
	return { deleted: true };
});

/** The person's lists, from their PDS (the index may not have them all). */
async function loadOwnLists(client: Client, did: Did) {
	const lists: Array<{ uri: string; name: string; listType?: string }> = [];
	let cursor: string | undefined;
	do {
		const response = await client.get('com.atproto.repo.listRecords', {
			params: { repo: did, collection: LIST_COLLECTION, cursor, limit: 100 }
		});
		if (!response.ok) {
			error(response.status, responseMessage(response.data, 'Could not load your lists'));
		}
		for (const record of response.data.records) {
			const value = record.value as { name?: unknown; listType?: unknown };
			if (typeof value.name !== 'string') continue;
			lists.push({
				uri: record.uri,
				name: value.name.trim(),
				...(typeof value.listType === 'string' ? { listType: value.listType } : {})
			});
		}
		cursor = response.data.cursor;
	} while (cursor);
	return lists;
}

/** The person's diary entries for one title (reviews and unrated logs), newest first. */
async function loadDiaryEntries(
	client: Client,
	did: Did,
	media: v.InferOutput<typeof mediaIdentitySchema>
) {
	const params = {
		actor: did,
		creativeWorkType: media.creativeWorkType,
		identifiersTmdbId: String(media.tmdbId),
		limit: 100
	};
	const [lists, reviews, items] = await Promise.all([
		loadOwnLists(client, did),
		contrail.get('watch.atmo.review.listRecords', { params }),
		contrail.get('watch.atmo.listItem.listRecords', { params })
	]);
	if (!reviews.ok || !items.ok) error(502, 'Could not load your diary entries');

	return diaryEntries(
		lists,
		items.data.records.filter((item) => item.did === did),
		reviews.data.records.filter((review) => review.did === did),
		media.creativeWorkType
	);
}

/**
 * The stars on the title page. A rating goes on the latest diary entry, or a
 * new log dated today when there is none. Clearing removes the current rating:
 * an entry with text keeps it (rating 0), one without becomes an unrated log.
 */
export const rateMedia = command(
	v.object({
		media: mediaSchema,
		/** 0 clears the current rating. */
		rating: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(10)),
		/** `YYYY-MM-DD` in the person's time zone, for a new log. */
		today: v.pipe(v.string(), v.check(isCalendarDate, 'Invalid date'))
	}),
	async ({ media, rating, today }) => {
		const { client, did } = requireSession();
		const entries = await loadDiaryEntries(client, did, media);
		const target = rating > 0 ? entries[0] : latestRated(entries);

		if (!target) {
			if (rating === 0) return { rating: 0 };
			await writeLog(client, did, media, undefined, {
				watchedDate: today,
				rating,
				text: '',
				containsSpoilers: false,
				isRevisit: false
			});
			return { rating };
		}

		const entry = await getOwnedEntry(client, did, target.uri);
		if (!entryMatchesMedia(entry, media)) error(404, 'Entry not found');
		const draft = toDraft(entry);
		if (entry.kind === 'review' && rating === 0 && !draft.text.trim()) {
			// popfeed has no rating-0 log: the watch stays in the diary as an unrated entry.
			const watchedAt = typeof entry.value.createdAt === 'string' ? entry.value.createdAt : null;
			if (!watchedAt) error(400, 'This entry has no date');
			await addToWatchedList({
				client,
				did,
				media,
				metadata: await loadMetadata(media),
				poster: entry.value.poster,
				watchedAt,
				always: true
			});
			await deleteEntry(client, did, entry, 'Could not clear the rating');
			return { rating: 0 };
		}

		await writeLog(client, did, media, target.uri, {
			watchedDate: draft.watchedDate ?? today,
			rating,
			text: draft.text,
			containsSpoilers: draft.containsSpoilers,
			isRevisit: draft.isRevisit
		});
		return { rating };
	}
);
