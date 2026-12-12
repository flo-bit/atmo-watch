import { command } from '$app/server';
import { requireViewer } from '$lib/server/watch-viewer';
import { error } from '@sveltejs/kit';
import * as v from 'valibot';
import {
	buildListItemRecord,
	buildReviewRecord,
	defaultWatchedListName,
	isWatchedList,
	isWatchedMarker,
	LIST_COLLECTION,
	LIST_ITEM_COLLECTION,
	planRating,
	REVIEW_COLLECTION,
	watchedItemDates,
	type PopfeedListItem,
	type PopfeedReview,
	type WatchRecord
} from '@atmo-dev/kit/watch-data';
import {
	createdAtToWatchedDate,
	isAllowedWatchedDate,
	isCalendarDate,
	isSameWatchedDay,
	REVIEW_MAX_BYTES,
	reviewTextLimit,
	watchedDateToCreatedAt
} from '$lib/diary';
import { isLikedList } from '$lib/liked';
import { logKind } from '$lib/server/log-records';
import {
	identitySchema,
	loadMetadata,
	mediaSchema,
	refSchema,
	uploadPoster
} from '$lib/server/watch-media';
import { assertTarget, disposableItem, readWatch, withWatchWriter } from '$lib/server/watch-writes';

const stars = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(10));
const calendar = v.pipe(v.string(), v.check(isCalendarDate, 'Invalid date'));
const saveLogSchema = v.object({
	expectedDid: v.string(),
	media: mediaSchema,
	entryUri: v.optional(refSchema.entries.uri),
	entryCid: v.optional(refSchema.entries.cid),
	watchedDate: calendar,
	rating: stars,
	text: v.pipe(v.string(), v.trim(), v.maxLength(REVIEW_MAX_BYTES)),
	containsSpoilers: v.boolean(),
	isRevisit: v.boolean()
});
const protectedEntry =
	'This entry has extra details that would be lost. Manage it in the app where you logged it.';
const listConflict = 'Another list uses the watched list name. Rename it first.';
type Entry = WatchRecord<PopfeedReview> | WatchRecord<PopfeedListItem>;
function findEntry(entries: Entry[], uri: string) {
	const entry = entries.find((record) => record.uri === uri);
	if (!entry)
		error(409, 'This entry is no longer available for this title. Reload to check your diary.');
	return entry;
}
function watchedAt(value: Entry['value']) {
	return value.$type === REVIEW_COLLECTION ? value.createdAt : (value.completedAt ?? value.addedAt);
}

export const loadLogDraft = command(
	v.object({
		expectedDid: v.string(),
		media: identitySchema,
		entryUri: v.optional(refSchema.entries.uri)
	}),
	async ({ expectedDid, media, entryUri }) => {
		const { client, did } = requireViewer(expectedDid);
		const { lists, reviews, items } = await readWatch(client, did, { media, reviews: true });
		const has = (matches: (list: (typeof lists)[number]['value']) => boolean) =>
			lists.some(
				(list) => matches(list.value) && items.some((item) => item.value.listUri === list.uri)
			);
		const liked = has(isLikedList);
		if (!entryUri)
			return {
				liked,
				previouslyLogged:
					reviews.length > 0 || has((list) => isWatchedList(list, media.creativeWorkType)),
				entry: null
			};
		const { value, cid } = findEntry([...reviews, ...items], entryUri);
		const review = value.$type === REVIEW_COLLECTION ? value : undefined;
		return {
			liked,
			previouslyLogged: true,
			entry: {
				cid,
				kind: review ? ('review' as const) : ('watched' as const),
				watchedDate: createdAtToWatchedDate(watchedAt(value)),
				rating: review?.rating ?? 0,
				text: review?.text ?? '',
				containsSpoilers: review?.containsSpoilers ?? false,
				isRevisit: review?.isRevisit ?? false
			}
		};
	}
);

export const saveLog = command(
	saveLogSchema,
	async ({ expectedDid, media, entryUri, entryCid, watchedDate, ...input }) => {
		const { client, did } = requireViewer(expectedDid);
		const now = Date.now();
		if (!isAllowedWatchedDate(watchedDate, now))
			error(400, 'Pick a date that is not in the future');
		return withWatchWriter(
			client,
			did,
			{ media, reviews: !!entryUri },
			async ({ lists, items, reviews, save, remove, signal }) => {
				const target = entryUri ? findEntry([...reviews, ...items], entryUri) : undefined;
				if (target && target.cid !== entryCid)
					error(409, 'This entry changed. Reopen it before editing.');
				const existing = target?.value;
				const kind = logKind(input);
				if (existing?.$type === REVIEW_COLLECTION && kind === 'watched')
					error(400, 'Add a rating or a review, or delete this entry');
				const limit = reviewTextLimit(
					existing?.$type === REVIEW_COLLECTION ? existing.text : undefined
				);
				if (input.text.length > limit)
					error(400, `Reviews can be up to ${limit.toLocaleString('en-US')} characters`);
				if (new TextEncoder().encode(input.text).length > REVIEW_MAX_BYTES)
					error(400, 'This review is too long');
				const previous = existing && watchedAt(existing);
				const createdAt =
					previous && isSameWatchedDay(previous, watchedDate)
						? previous
						: watchedDateToCreatedAt(watchedDate, now);
				if (existing?.$type === LIST_ITEM_COLLECTION && target) {
					if (kind === 'watched')
						return { uri: save({ ...existing, completedAt: createdAt }, target).uri, kind };
					// Apply Kit's promotion guard to this specific diary item (also for text-only edits).
					const promotion = planRating({
						did,
						media,
						lists,
						items: items.filter((i) => i.uri === entryUri),
						reviews: [],
						rating: input.rating || 1,
						today: watchedDate,
						now
					});
					if (promotion.conflict || promotion.target?.uri !== entryUri) error(409, protectedEntry);
				}
				const metadata = await loadMetadata(media);
				const poster =
					media.posterUrl && (!existing?.poster || existing.posterUrl !== media.posterUrl)
						? await uploadPoster(client, media.posterUrl, signal)
						: existing?.poster;
				const prepared = { media, metadata, poster, existing };
				if (target) {
					const review = save(
						buildReviewRecord({ ...prepared, log: { ...input, createdAt } }),
						existing?.$type === REVIEW_COLLECTION ? target : undefined
					);
					if (existing?.$type === LIST_ITEM_COLLECTION) remove([target]);
					return { uri: review.uri, kind };
				}
				const name = defaultWatchedListName(media.creativeWorkType);
				const named = lists
					.filter((l) => l.value.name.trim() === name)
					.sort((a, b) => (a.uri < b.uri ? -1 : 1));
				const typed = media.creativeWorkType === 'movie' ? 'watched_movies' : 'watched_tv_shows';
				const list = named.find(
					({ value }) => !value.listType || value.listType === 'watched' || value.listType === typed
				);
				if (!list && named.length) error(409, listConflict);
				const listUri =
					list?.uri ??
					save({
						$type: LIST_COLLECTION,
						name,
						listType: 'watched',
						createdAt: new Date(now).toISOString(),
						ordered: false,
						tags: []
					}).uri;
				const inList = items.filter((item) => item.value.listUri === listUri);
				const watch = (mode: 'log' | 'marker') =>
					save(
						buildListItemRecord({
							...prepared,
							listUri,
							listType: list ? list.value.listType : 'watched',
							...watchedItemDates(createdAt, mode, now)
						})
					);
				if (kind === 'watched') {
					const log = watch('log');
					remove(
						inList.filter(
							({ value }) =>
								isWatchedMarker(value) &&
								(!value.listType || value.listType === 'watched' || value.listType === typed) &&
								disposableItem(value, true)
						)
					);
					return { uri: log.uri, kind };
				}
				const review = save(buildReviewRecord({ ...prepared, log: { ...input, createdAt } }));
				if (!inList.length) watch('marker');
				return { uri: review.uri, kind };
			}
		);
	}
);

export const deleteLog = command(
	v.object({
		expectedDid: v.string(),
		media: identitySchema,
		entryUri: refSchema.entries.uri,
		entryCid: refSchema.entries.cid
	}),
	async ({ expectedDid, media, entryUri, entryCid }) => {
		const { client, did } = requireViewer(expectedDid);
		return withWatchWriter(
			client,
			did,
			{ media, reviews: true },
			async ({ items, reviews, remove }) => {
				const entry = findEntry([...items, ...reviews], entryUri);
				assertTarget({ uri: entryUri, cid: entryCid }, entry);
				remove([entry]);
				return { deleted: true };
			}
		);
	}
);

/** A clear is bound to the displayed rated entry, not simply the next rated one in the repo. */
export const rateMedia = command(
	v.object({
		expectedDid: v.string(),
		media: mediaSchema,
		rating: stars,
		today: calendar,
		expected: v.nullable(refSchema)
	}),
	async ({ expectedDid, media, rating, today, expected }) => {
		const { client, did } = requireViewer(expectedDid);
		const now = Date.now();
		if (!isAllowedWatchedDate(today, now)) error(400, 'Pick a date that is not in the future');
		return withWatchWriter(
			client,
			did,
			{ media, reviews: true },
			async ({ lists, items, reviews, save, remove, signal }) => {
				const plan = planRating({ did, media, now, today, rating, lists, items, reviews });
				if (plan.conflict === 'list-type') error(409, listConflict);
				if (plan.conflict) error(409, protectedEntry);
				assertTarget(expected, plan.target);
				if (!plan.review && !plan.watched) return { rating };
				if (plan.review) {
					const day = createdAtToWatchedDate(plan.review.createdAt);
					if (!day || !isAllowedWatchedDate(day, now))
						error(400, 'Pick a date that is not in the future');
				}
				const metadata = await loadMetadata(media);
				const poster = plan.uploadPosterUrl
					? await uploadPoster(client, plan.uploadPosterUrl, signal)
					: plan.poster;
				const existing = plan.target?.value;
				const prepared = { media, metadata, poster, existing };
				if (plan.review)
					save(
						buildReviewRecord({ ...prepared, log: plan.review }),
						existing?.$type === REVIEW_COLLECTION ? plan.target : undefined
					);
				if (plan.watched) {
					const { list, addedAt, completedAt } = plan.watched;
					const listUri = 'uri' in list ? list.uri : save(list).uri;
					const listType = 'uri' in list ? list.value.listType : list.listType;
					save(buildListItemRecord({ ...prepared, addedAt, completedAt, listUri, listType }));
				}
				remove(plan.remove);
				return { rating };
			}
		);
	}
);
