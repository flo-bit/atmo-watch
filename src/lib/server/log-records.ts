import type { Main as ListItemRecord } from '$lib/contrail/types/types/social/popfeed/feed/listItem';
import type { Main as ReviewRecord } from '$lib/contrail/types/types/social/popfeed/feed/review';
import { backdropUrl } from '$lib/images';
import type { MediaImage, SupportedCreativeWorkType } from '$lib/types';

export const REVIEW_COLLECTION = 'social.popfeed.feed.review';
export const LIST_COLLECTION = 'social.popfeed.feed.list';
export const LIST_ITEM_COLLECTION = 'social.popfeed.feed.listItem';

export type LogMedia = {
	creativeWorkType: SupportedCreativeWorkType;
	tmdbId: number;
	posterUrl?: string;
};

export type LogMetadata = {
	title: string;
	backdrop: MediaImage | null;
	genres: string[];
	imdbId?: string;
	releaseDate?: string;
	mainCredit?: string;
	mainCreditRole?: string;
};

export type LogInput = {
	/** ISO datetime for the watched date (see `watchedDateToCreatedAt`). */
	createdAt: string;
	/** 1–10, or 0 for a written review without a rating. */
	rating: number;
	text: string;
	containsSpoilers: boolean;
	isRevisit: boolean;
};

type StoredReviewValue = Record<string, unknown> & {
	identifiers?: Record<string, unknown>;
};

/**
 * Builds a `social.popfeed.feed.review` for one logged watch. When editing,
 * unknown fields from the existing record are kept so other clients' data
 * survives.
 */
export function buildReviewRecord({
	existing,
	media,
	metadata,
	poster,
	tags,
	log
}: {
	existing?: StoredReviewValue;
	media: LogMedia;
	metadata: LogMetadata;
	poster?: unknown;
	/** Replaces the existing record's tags (the Letterboxd import sets them). */
	tags?: string[];
	log: LogInput;
}) {
	const backdrop = backdropUrl(metadata.backdrop, 'original');
	const posterUrl = media.posterUrl ?? existing?.posterUrl;
	return {
		...(existing ?? {}),
		$type: REVIEW_COLLECTION,
		identifiers: {
			...(existing?.identifiers ?? {}),
			tmdbId: String(media.tmdbId),
			...(metadata.imdbId ? { imdbId: metadata.imdbId } : {})
		},
		creativeWorkType: media.creativeWorkType,
		rating: log.rating,
		createdAt: log.createdAt,
		title: metadata.title,
		text: log.text,
		containsSpoilers: log.containsSpoilers,
		facets: Array.isArray(existing?.facets) ? existing.facets : [],
		genres: metadata.genres,
		isRevisit: log.isRevisit,
		tags: tags ?? (Array.isArray(existing?.tags) ? existing.tags : []),
		...(poster ? { poster } : {}),
		...(typeof posterUrl === 'string' && posterUrl ? { posterUrl } : {}),
		...(backdrop ? { backdropUrl: backdrop } : {}),
		...(metadata.releaseDate ? { releaseDate: metadata.releaseDate } : {}),
		...(metadata.mainCredit ? { mainCredit: metadata.mainCredit } : {}),
		...(metadata.mainCreditRole ? { mainCreditRole: metadata.mainCreditRole } : {})
	} as ReviewRecord;
}

/**
 * What a new log writes. Ratings and written reviews become review records;
 * a watch with neither is a watched-list item (popfeed has no rating-0 log).
 */
export function logKind(log: Pick<LogInput, 'rating' | 'text'>): 'review' | 'watched' {
	return log.rating > 0 || log.text.trim() ? 'review' : 'watched';
}

/** Later of two ISO datetimes; invalid values lose. */
export function laterDate(left: unknown, right: string) {
	if (typeof left !== 'string') return right;
	const leftTime = Date.parse(left);
	return Number.isNaN(leftTime) || Date.parse(right) > leftTime ? right : left;
}

/**
 * A `social.popfeed.feed.listItem`. With `completedAt` it is a watch without a
 * rating (in a watched list); without, a plain item such as a watchlist entry.
 */
export function buildListItemRecord({
	listUri,
	listType,
	media,
	metadata,
	poster,
	addedAt,
	completedAt
}: {
	listUri: string;
	listType?: string;
	media: LogMedia;
	metadata: LogMetadata;
	poster?: unknown;
	addedAt: string;
	completedAt?: string;
}) {
	const backdrop = backdropUrl(metadata.backdrop, 'original');
	return {
		$type: LIST_ITEM_COLLECTION,
		listUri,
		...(listType ? { listType } : {}),
		identifiers: {
			tmdbId: String(media.tmdbId),
			...(metadata.imdbId ? { imdbId: metadata.imdbId } : {})
		},
		creativeWorkType: media.creativeWorkType,
		title: metadata.title,
		addedAt,
		...(completedAt ? { completedAt, status: '#finished' as const } : {}),
		genres: metadata.genres,
		...(poster ? { poster } : {}),
		...(media.posterUrl ? { posterUrl: media.posterUrl } : {}),
		...(backdrop ? { backdropUrl: backdrop } : {}),
		...(metadata.releaseDate ? { releaseDate: metadata.releaseDate } : {}),
		...(metadata.mainCredit ? { mainCredit: metadata.mainCredit } : {}),
		...(metadata.mainCreditRole ? { mainCreditRole: metadata.mainCreditRole } : {})
	} as ListItemRecord;
}

/**
 * Dates for a watched-list item. The diary tells two kinds apart:
 * - `log`: an unrated diary entry; `completedAt` is the watched date and
 *   differs from `addedAt`.
 * - `marker`: "this title is watched" next to a review; both dates are equal,
 *   so the diary hides it whenever the title has a review.
 */
export function watchedItemDates(watchedAt: string, kind: 'log' | 'marker', now = Date.now()) {
	if (kind === 'marker') return { addedAt: watchedAt, completedAt: watchedAt };
	let addedAt = new Date(now).toISOString();
	if (addedAt === watchedAt) addedAt = new Date(now + 1).toISOString();
	return { addedAt, completedAt: watchedAt };
}

/** A plain "watched" marker rather than a diary entry (see `watchedItemDates`). */
export function isWatchedMarker(value: { addedAt?: unknown; completedAt?: unknown }) {
	return (
		typeof value.completedAt !== 'string' ||
		Date.parse(value.completedAt) === Date.parse(String(value.addedAt))
	);
}
