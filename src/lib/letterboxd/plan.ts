import { filmKey, type LetterboxdExport, type LetterboxdFilm } from './export';
import {
	importRkey,
	itemFingerprint,
	reviewFingerprint,
	sourceKey,
	tidDate,
	watchedAt
} from './keys';
import { normalizeName, truncateBytes } from './text';

export const FAVORITES_LIST = { name: 'Favorites', listType: 'favorites' } as const;

export const MATCH_BATCH_SIZE = 20;
/** applyWrites allows more, but small batches keep progress fine-grained and under PDS write limits. */
export const IMPORT_BATCH_SIZE = 25;
export const REMEMBER_BATCH_SIZE = 1000;
/** The most films one imported list gets; `itemOrder` holds one URI per film. */
export const MAX_LIST_ITEMS = 10_000;
/** Lexicon limits, in UTF-8 bytes. */
export const LIST_NAME_BYTES = 100;
export const LIST_DESCRIPTION_BYTES = 500;

/** A TMDB movie or show a Letterboxd film was matched to. */
export type FilmMatch = {
	tmdbId: number;
	title: string;
	posterUrl?: string;
	/** Release year, when TMDB has one. */
	year?: number;
	/** A show (Letterboxd lists some miniseries and TV films as films); a movie when absent. */
	creativeWorkType?: 'tv_show';
	/** Not the same title and year: a best guess worth a second look. */
	doubtful?: true;
	/** Picked by hand. */
	manual?: true;
	/**
	 * `mediaId`s of what TMDB returned for this title's searches: the films an
	 * earlier import can have picked for it (see corrections in `planImport`).
	 */
	seen?: string[];
};

/** A movie or show by TMDB id; a movie unless it says otherwise. */
export type MediaRef = { tmdbId: number; creativeWorkType?: 'tv_show'; source?: string };

/** How the import tells titles apart: the TMDB id for a movie, `tv_show:<id>` for a show. */
export function mediaId(media: MediaRef) {
	return media.creativeWorkType === 'tv_show' ? `tv_show:${media.tmdbId}` : String(media.tmdbId);
}

/** A film in a list's planned order (see `ImportListRecord.itemOrder`). */
export function orderEntry(media: MediaRef): number | string {
	return media.creativeWorkType === 'tv_show' ? `tv_show:${media.tmdbId}` : media.tmdbId;
}

/**
 * The record an earlier import wrote for this same export entry with another
 * film (the match was wrong). Once this entry's record is written, it is
 * deleted, if it still holds that film and is as the import wrote it.
 */
export type ImportReplaced = {
	collection: 'review' | 'listItem';
	rkey: string;
	tmdbId: number;
	creativeWorkType: string;
	/** `reviewFingerprint`/`itemFingerprint` of the record as the import wrote it. */
	fingerprint: string;
};

export type ImportReview = MediaRef & {
	kind: 'review';
	title: string;
	posterUrl?: string;
	/** YYYY-MM-DD */
	date: string;
	/** 1–10, or 0 for a written review without a rating. */
	rating: number;
	isRevisit: boolean;
	text: string;
	tags: string[];
	replaces?: ImportReplaced;
};

export type ImportListItem = MediaRef & {
	kind: 'watched' | 'watchlist' | 'liked';
	title: string;
	posterUrl?: string;
	/** YYYY-MM-DD */
	date: string;
	replaces?: ImportReplaced;
};

/**
 * Sets the rating of a review an earlier import wrote to the person's
 * current Letterboxd rating, if it still has the rating it was given then.
 */
export type ImportRatingUpdate = MediaRef & {
	kind: 'rating';
	rkey: string;
	title: string;
	posterUrl?: string;
	/** YYYY-MM-DD */
	date: string;
	rating: number;
	from: number;
	/** `reviewFingerprint` of the review as the import wrote it. */
	fingerprint: string;
};

/**
 * Which list an imported list or its items belong to: an existing list
 * (`uri`), or a new one whose record key comes from the name and date.
 */
export type ImportListRef = {
	name: string;
	/** YYYY-MM-DD the list was made. */
	date: string;
	/** Only the favourites list has a type; imported lists have none. */
	listType?: typeof FAVORITES_LIST.listType;
	uri?: string;
};

/** Creates a list, or adds the new films to the order of an existing one. */
export type ImportListRecord = {
	kind: 'list';
	source?: 'favorites';
	list: ImportListRef;
	description: string;
	tags: string[];
	/**
	 * The films in Letterboxd's order: item URIs, or for an item this import
	 * creates the TMDB id (a movie) or `tv_show:<id>`.
	 */
	itemOrder: Array<string | number>;
	/** Items replaced by a corrected match (by URI), with the entry that takes their place. */
	replaced?: { uri: string; entry: string | number }[];
};

/** A film in an imported list (or the favourites). */
export type ImportListEntry = MediaRef & {
	kind: 'listItem';
	list: ImportListRef;
	title: string;
	posterUrl?: string;
	/** The list's date. */
	date: string;
	note: string;
	replaces?: ImportReplaced;
};

export type ImportItem =
	ImportReview | ImportListItem | ImportListRecord | ImportListEntry | ImportRatingUpdate;

/** A list the person already has, with its movies by TMDB id. */
export type ExistingList = {
	uri: string;
	name: string;
	listType?: string;
	itemOrder?: string[];
	/** It holds something other than films and shows (books, games…): never add films to it. */
	otherMedia?: boolean;
	/** `mediaId` (or `<type>:<id>` for other media) → item URI */
	items: Record<string, string>;
};

/**
 * A record an earlier import wrote that is still here, with what it holds,
 * so a re-run can correct its match or its rating.
 */
export type ImportedRecord = {
	/** The PDS revision matches a confirmed import receipt, including all extensions. */
	verified: boolean;
	source?: string;
	rkey: string;
	uri: string;
	/** A review; an item in the watched list, watchlist or Liked list; or `list:<uri>`. */
	slot: string;
	tmdbId: string;
	creativeWorkType: string;
	title: string;
	/** YYYY-MM-DD it was watched or added. */
	date: string;
	rating?: number;
	/** `reviewFingerprint` or `itemFingerprint` of the record now. */
	fingerprint: string;
};

/** What the person already has, so a re-run skips it. */
export type ExistingState = {
	/** `${mediaId}|${YYYY-MM-DD}` of existing reviews. */
	reviews: string[];
	/** `mediaId`s already in a watched list. */
	watched: string[];
	/** `mediaId`s already in a watchlist. */
	watchlist: string[];
	/** `mediaId`s already in the Liked list. */
	liked?: string[];
	/** The favourites list and lists without a list type (or popfeed's `default`). */
	lists?: ExistingList[];
	/** Record keys of the person's reviews, lists and list items now. */
	rkeys?: string[];
	/**
	 * Record keys an earlier import on this device wrote. Anything with one of
	 * these keys that is gone now was removed by hand, so it stays removed.
	 */
	imported?: string[];
	removedSources?: string[];
	pending?: string[];
	pendingSources?: string[];
	/** The records with one of those keys that are here now. */
	importedRecords?: ImportedRecord[];
};

export type PreviewFilm = MediaRef & { title: string; posterUrl?: string };

/** How many films of each kind the summary shows posters for. */
const PREVIEW_SIZE = 8;

export type ListSummary = {
	name: string;
	added: number;
	total: number;
	existing: boolean;
	/** Films left out because the list is longer than `MAX_LIST_ITEMS`. */
	capped: number;
	/** A few of the films added, for posters. */
	films: PreviewFilm[];
};

export type ImportPlan = {
	items: ImportItem[];
	counts: {
		diary: number;
		ratings: number;
		reviews: number;
		watched: number;
		watchlist: number;
		liked: number;
		existing: number;
		/** Imported before and removed by hand since: not added again. */
		removed: number;
		/** Earlier imports' records for another film, replaced by the right one. */
		corrected: number;
		/** Earlier imports' reviews set to the current Letterboxd rating. */
		updated: number;
		/** Earlier imports' records that would be corrected or updated, but the person changed them. */
		changed: number;
	};
	/** Favourites to add, or `skipped` when the person already has some. */
	favorites: { added: number; skipped: boolean };
	/** A few films of each kind, for posters. */
	previews: Record<
		'diary' | 'ratings' | 'watched' | 'watchlist' | 'liked' | 'favorites',
		PreviewFilm[]
	>;
	/** Favourite film links that appear nowhere else in the export. */
	unresolvedFavorites: string[];
	/** Lists that get new films. */
	lists: ListSummary[];
	unmatched: LetterboxdFilm[];
	leftOut: string[];
	/**
	 * Record keys of things already here that an earlier import wrote (before
	 * imports were remembered), so they can be remembered now.
	 */
	known: string[];
};

/** A list without a special purpose: untyped, or popfeed's `default`. */
export function isPlainList(list: { listType?: string }) {
	return !list.listType || list.listType === 'default';
}

/** `id` is a `mediaId`: the TMDB id of a movie, `tv_show:<id>` of a show. */
export function reviewKey(id: number | string, date: string) {
	return `${id}|${date.slice(0, 10)}`;
}

/** Every distinct film in the export, for matching. */
export function exportFilms(data: LetterboxdExport): LetterboxdFilm[] {
	const films = new Map<string, LetterboxdFilm>();
	for (const film of [
		...data.logs,
		...data.ratings,
		...data.watched,
		...data.watchlist,
		...data.liked,
		...data.favorites,
		...data.lists.flatMap((list) => list.films)
	]) {
		const key = filmKey(film);
		if (!films.has(key)) films.set(key, { name: film.name, year: film.year });
	}
	return [...films.values()];
}

/** Letterboxd stars (0.5–5) to a 1–10 rating. */
export function toTenPointRating(stars: number | null) {
	if (stars === null) return 0;
	return Math.min(10, Math.max(1, Math.round(stars * 2)));
}

function mediaOf(match: FilmMatch) {
	return {
		tmdbId: match.tmdbId,
		...(match.creativeWorkType === 'tv_show' ? { creativeWorkType: 'tv_show' as const } : {}),
		title: match.title,
		...(match.posterUrl ? { posterUrl: match.posterUrl } : {})
	};
}

function storedMediaId(record: ImportedRecord) {
	return record.creativeWorkType === 'tv_show' ? `tv_show:${record.tmdbId}` : record.tmdbId;
}

function replaced(record: ImportedRecord): ImportReplaced {
	return {
		collection: record.slot === 'review' ? 'review' : 'listItem',
		rkey: record.rkey,
		tmdbId: Number(record.tmdbId),
		creativeWorkType: record.creativeWorkType,
		fingerprint: record.fingerprint
	};
}

function mediaFromId(id: string): MediaRef {
	return id.startsWith('tv_show:')
		? { tmdbId: Number(id.slice('tv_show:'.length)), creativeWorkType: 'tv_show' }
		: { tmdbId: Number(id) };
}

/** What a review the import writes for this entry holds (see `buildImportReview`). */
function expectedReview(item: ImportReview, rating: number) {
	return reviewFingerprint({
		rating,
		text: truncateBytes(item.text, 100_000),
		createdAt: watchedAt(item.date),
		isRevisit: item.isRevisit,
		containsSpoilers: false,
		tags: item.tags.map((tag) => truncateBytes(tag, 50)).filter(Boolean)
	});
}

/** What a watched, watchlist or Liked item the import writes holds (see `buildImportListItem`). */
function expectedListItem(item: Pick<ImportListItem, 'kind' | 'date'>) {
	const at = watchedAt(item.date);
	return itemFingerprint({ addedAt: at, ...(item.kind === 'watched' ? { completedAt: at } : {}) });
}

/** What a film in an imported list holds (see `buildImportListEntry`). */
function expectedListEntry(item: ImportListEntry) {
	return itemFingerprint({
		addedAt: watchedAt(item.date),
		...(item.note ? { description: truncateBytes(item.note, 5000) } : {})
	});
}

/** An export entry in one place (a kind and day, or a list), for telling its records apart. */
type Occupant = { key: string; match: FilmMatch | null };

/**
 * Turns an export into the records to write:
 * - every diary row (and review without a diary row) is a review; an unrated
 *   row without text only marks the film as watched. A film's latest diary
 *   row gets its current rating from ratings.csv when that differs.
 * - a rated film without a diary row is one review dated when it was rated
 * - a watched film without a diary row or rating is a watched list item
 * - the watchlist becomes watchlist items, liked films items in the Liked list
 * - the profile's favourite films fill the favourites list, if it is empty
 * - each list becomes an ordered list; one with the same name gets only the
 *   films it is missing
 * Films in `skip`, unmatched films, and anything in `existing` are left out.
 * On a re-run, a record an earlier import wrote for an export entry that now
 * matches another film is replaced, and its reviews get the current rating,
 * but only records the import wrote and the person hasn't changed since. The
 * earlier record is found by its key, which the import derives from the entry
 * (kind and day, or list) and the film: one of the films TMDB returns for the
 * entry's title (`FilmMatch.seen`), which is where the earlier match came
 * from. When that could be more than one record, or another entry's, nothing
 * is replaced.
 */
export function planImport(
	data: LetterboxdExport,
	matches: Record<string, FilmMatch | null>,
	existing: ExistingState = { reviews: [], watched: [], watchlist: [] },
	skip: ReadonlySet<string> = new Set(),
	today = new Date().toISOString().slice(0, 10)
): ImportPlan {
	const items: ImportItem[] = [];
	const unmatched = new Map<string, LetterboxdFilm>();

	const reviews = new Set(existing.reviews);
	const seenIn = {
		watched: new Set(existing.watched),
		watchlist: new Set(existing.watchlist),
		liked: new Set(existing.liked ?? [])
	};
	const logged = new Set<string>();
	const counts: ImportPlan['counts'] = {
		diary: 0,
		ratings: 0,
		reviews: 0,
		watched: 0,
		watchlist: 0,
		liked: 0,
		existing: 0,
		removed: 0,
		corrected: 0,
		updated: 0,
		changed: 0
	};
	const previews: ImportPlan['previews'] = {
		diary: [],
		ratings: [],
		watched: [],
		watchlist: [],
		liked: [],
		favorites: []
	};
	function preview(kind: keyof ImportPlan['previews'], film: PreviewFilm) {
		const list = previews[kind];
		if (list.length >= PREVIEW_SIZE || list.some((other) => mediaId(other) === mediaId(film))) {
			return;
		}
		list.push({
			tmdbId: film.tmdbId,
			...(film.creativeWorkType === 'tv_show' ? { creativeWorkType: 'tv_show' as const } : {}),
			title: film.title,
			...(film.posterUrl ? { posterUrl: film.posterUrl } : {})
		});
	}
	const leftOut: string[] = [];
	function leaveOut(title: string) {
		counts.changed++;
		leftOut.push(title);
	}
	const plannedSources = new Set<string>();
	const imported = new Set(existing.imported ?? []);
	const present = new Set(existing.rkeys ?? []);
	const removedSources = new Set(existing.removedSources);
	const pendingKeys = new Set(existing.pending);
	const pendingSources = new Set(existing.pendingSources);
	const importedRecords = new Map(
		(existing.importedRecords ?? [])
			.filter((record) => imported.has(record.rkey))
			.map((record) => [record.rkey, record])
	);
	const priorSources = new Set([...importedRecords.values()].map((record) => record.source));
	/** Earlier records already being replaced. */
	const claimed = new Set<string>();
	const known = new Set<string>();
	/** Remembers `rkey` as imported when the record with that key is here. */
	function noteKnown(rkey: string) {
		if (present.has(rkey) && !imported.has(rkey)) known.add(rkey);
	}

	function uncertain(rkey: string, source: string, title: string) {
		if (!pendingKeys.has(rkey) && !pendingSources.has(source)) return false;
		leaveOut(title);
		return true;
	}

	/**
	 * Whether an earlier import already wrote this record: if it is gone, the
	 * person removed it and it stays removed; if it is there (perhaps edited),
	 * it is already imported.
	 */
	function wasRemoved(
		key: ImportReview | ImportListItem | (MediaRef & { kind: 'listItem'; list: ImportListRef }),
		match: FilmMatch
	) {
		const rkey = importRkey(key);
		if (key.source && removedSources.has(key.source)) {
			counts.removed++;
			return true;
		}
		if (key.source && plannedSources.has(key.source)) {
			leaveOut(match.title);
			return true;
		}
		if (key.source) plannedSources.add(key.source);
		if (!imported.has(rkey)) {
			// Legacy tombstones have no source. A missing candidate on the same
			// date/list might be this entry. Do not silently restore it under a new ID.
			if (
				imported.size &&
				match.seen?.some((id) => {
					if (id === mediaId(match)) return false;
					const media = mediaFromId(id);
					const alternate = importRkey({
						...key,
						tmdbId: media.tmdbId,
						creativeWorkType: media.creativeWorkType
					});
					return imported.has(alternate) && !present.has(alternate);
				})
			) {
				leaveOut(match.title);
				return true;
			}
			return false;
		}
		if (present.has(rkey)) counts.existing++;
		else counts.removed++;
		return true;
	}

	/** What each place (`<kind>|<day>`, or `list:<uri>`) holds now, by `mediaId`. */
	const wanted = new Map<string, Set<string>>();
	function want(place: string, media: MediaRef) {
		const set = wanted.get(place) ?? new Set<string>();
		set.add(mediaId(media));
		wanted.set(place, set);
	}
	/** The export entries in each place, matched or not. */
	const occupants = new Map<string, Occupant[]>();
	function occupy(place: string, film: LetterboxdFilm) {
		const key = filmKey(film);
		const list = occupants.get(place) ?? [];
		if (!list.some((other) => other.key === key)) {
			list.push({ key, match: skip.has(key) ? null : (matches[key] ?? null) });
		}
		occupants.set(place, list);
	}

	/**
	 * The record an earlier import wrote for this entry with another film: the
	 * only imported record in this place whose key is the one the import gives
	 * this entry with one of the films TMDB returns for its title. Nothing when
	 * that is unclear: a guess, a film picked by hand, more than one such
	 * record, or another entry here that could have it or isn't matched now.
	 * `changed` when the person changed the record since.
	 */
	function findReplaced(
		film: LetterboxdFilm,
		match: FilmMatch,
		place: string,
		slot: string,
		source: string | undefined,
		keyOf: (media: MediaRef) => string,
		expected: string[]
	): ImportReplaced | 'changed' | undefined {
		const prior = source && priorSources.has(source) ? 'changed' : undefined;
		if (!match.seen || imported.size === 0) return prior;
		const others = (occupants.get(place) ?? []).filter((other) => other.key !== filmKey(film));
		const now = wanted.get(place) ?? new Set<string>();
		const hits: ImportedRecord[] = [];
		for (const id of match.seen) {
			if (id === mediaId(match) || now.has(id)) continue;
			const rkey = keyOf(mediaFromId(id));
			if (!imported.has(rkey)) continue;
			const record = importedRecords.get(rkey);
			if (!record || record.slot !== slot || storedMediaId(record) !== id) return 'changed';
			hits.push(record);
		}
		if (!hits.length) return prior;
		if (hits.length !== 1 || match.doubtful || match.manual) return 'changed';
		const [hit] = hits;
		const id = storedMediaId(hit);
		if (
			others.some(
				(other) =>
					!other.match?.seen || other.match.seen.includes(id) || mediaId(other.match) === id
			)
		) {
			return 'changed';
		}
		if (claimed.has(hit.rkey)) return 'changed';
		if (
			!hit.verified ||
			!source ||
			source.includes('~') ||
			hit.source !== source ||
			!expected.includes(hit.fingerprint)
		)
			return 'changed';
		claimed.add(hit.rkey);
		return replaced(hit);
	}

	type Pending = {
		item: ImportReview | ImportListItem;
		film: LetterboxdFilm;
		match: FilmMatch;
		place: string;
		counted: 'diary' | 'ratings' | 'watched' | 'watchlist' | 'liked';
		expected: string[];
	};
	/** New entries that may take the place of a wrong earlier match, decided once all are known. */
	const pending: Pending[] = [];

	function resolve(film: LetterboxdFilm) {
		const key = filmKey(film);
		if (skip.has(key)) return null;
		const match = matches[key];
		if (!match) {
			unmatched.set(key, { name: film.name, year: film.year });
			return null;
		}
		return match;
	}

	/** `diaryRating`: what an earlier import wrote, before current ratings were used. */
	function addReview(
		item: ImportReview,
		film: LetterboxdFilm,
		match: FilmMatch,
		counted: 'diary' | 'ratings',
		diaryRating = item.rating
	) {
		item.source = sourceKey(`review:${item.date}`, film);
		const place = `review|${item.date}`;
		want(place, item);
		const key = reviewKey(mediaId(item), item.date);
		const rkey = importRkey(item);
		if (uncertain(rkey, item.source, item.title)) return false;
		if (reviews.has(key)) {
			const stored = importedRecords.get(rkey);
			const wrote = expectedReview(item, diaryRating);
			const outdated = stored && stored.rating !== item.rating && item.rating > 0;
			if (
				outdated &&
				(!stored.verified ||
					stored.source !== item.source ||
					item.source.includes('~') ||
					stored.fingerprint !== wrote)
			) {
				// They changed it since: their version stays.
				leaveOut(item.title);
			} else if (outdated) {
				// Still the diary rating an earlier import gave it: now the current one.
				items.push({
					kind: 'rating',
					source: item.source,
					tmdbId: item.tmdbId,
					...(item.creativeWorkType ? { creativeWorkType: item.creativeWorkType } : {}),
					rkey,
					title: item.title,
					...(item.posterUrl ? { posterUrl: item.posterUrl } : {}),
					date: item.date,
					rating: item.rating,
					from: diaryRating,
					fingerprint: wrote
				});
				counts.updated++;
			} else {
				counts.existing++;
			}
			noteKnown(rkey);
			return false;
		}
		reviews.add(key);
		if (wasRemoved(item, match)) return false;
		if (diaryRating === 0 && !item.text && item.rating > 0) {
			// An earlier import marked this unrated diary row as watched; it has
			// the current rating now, so the review takes the marker's place.
			const marker = importedRecords.get(importRkey({ ...item, kind: 'watched' }));
			const wrote = expectedListItem({ kind: 'watched', date: item.date });
			if (
				marker &&
				marker.slot === 'watched' &&
				(!marker.verified ||
					marker.source !== item.source ||
					item.source.includes('~') ||
					marker.fingerprint !== wrote)
			) {
				leaveOut(item.title);
				return false;
			} else if (marker && marker.slot === 'watched' && !claimed.has(marker.rkey)) {
				claimed.add(marker.rkey);
				items.push({ ...item, replaces: replaced(marker) });
				counts.updated++;
				return true;
			}
		}
		items.push(item);
		pending.push({
			item,
			film,
			match,
			place,
			counted,
			expected: [expectedReview(item, item.rating), expectedReview(item, diaryRating)]
		});

		return true;
	}

	function addListItem(item: ImportListItem, film: LetterboxdFilm, match: FilmMatch) {
		item.source = sourceKey('watchedDate' in film ? `review:${item.date}` : item.kind, film);
		const place = `${item.kind}|${item.date}`;
		want(place, item);
		if (uncertain(importRkey(item), item.source, item.title)) return;
		const seen = seenIn[item.kind];
		const id = mediaId(item);
		if (seen.has(id)) {
			counts.existing++;
			noteKnown(importRkey(item));
			return;
		}
		seen.add(id);
		if (wasRemoved(item, match)) return;
		items.push(item);
		pending.push({
			item,
			film,
			match,
			place,
			counted: item.kind,
			expected: [expectedListItem(item)]
		});
	}

	// The latest diary row of each film carries its current rating (ratings.csv).
	const currentRating = new Map(data.ratings.map((entry) => [filmKey(entry), entry.rating]));
	const latestLog = new Map<string, (typeof data.logs)[number]>();
	for (const log of data.logs) {
		const key = filmKey(log);
		const latest = latestLog.get(key);
		if (!latest || log.watchedDate > latest.watchedDate) latestLog.set(key, log);
	}

	for (const log of data.logs) {
		const key = filmKey(log);
		logged.add(key);
		// Unrated rows without text are watched items; it depends on the rating, so both.
		occupy(`review|${log.watchedDate}`, log);
		occupy(`watched|${log.watchedDate}`, log);
		const match = resolve(log);
		if (!match) continue;
		const media = mediaOf(match);
		const rating = latestLog.get(key) === log ? (currentRating.get(key) ?? log.rating) : log.rating;
		if (rating === null && !log.review) {
			addListItem({ kind: 'watched', ...media, date: log.watchedDate }, log, match);
			continue;
		}
		addReview(
			{
				kind: 'review',
				...media,
				date: log.watchedDate,
				rating: toTenPointRating(rating),
				isRevisit: log.rewatch,
				text: log.review,
				tags: log.tags
			},
			log,
			match,
			'diary',
			toTenPointRating(log.rating)
		);
	}

	const rated = new Set<string>();
	for (const entry of data.ratings) {
		const key = filmKey(entry);
		rated.add(key);
		if (logged.has(key)) continue;
		occupy(`review|${entry.date}`, entry);
		const match = resolve(entry);
		if (!match) continue;
		addReview(
			{
				kind: 'review',
				...mediaOf(match),
				date: entry.date,
				rating: toTenPointRating(entry.rating),
				isRevisit: false,
				text: '',
				tags: []
			},
			entry,
			match,
			'ratings'
		);
	}

	for (const entry of data.watched) {
		const key = filmKey(entry);
		if (logged.has(key) || rated.has(key)) continue;
		occupy(`watched|${entry.date}`, entry);
		const match = resolve(entry);
		if (!match) continue;
		addListItem({ kind: 'watched', ...mediaOf(match), date: entry.date }, entry, match);
	}

	for (const entry of data.watchlist) {
		occupy(`watchlist|${entry.date}`, entry);
		const match = resolve(entry);
		if (!match) continue;
		addListItem({ kind: 'watchlist', ...mediaOf(match), date: entry.date }, entry, match);
	}

	for (const entry of data.liked) {
		occupy(`liked|${entry.date}`, entry);
		const match = resolve(entry);
		if (!match) continue;
		addListItem({ kind: 'liked', ...mediaOf(match), date: entry.date }, entry, match);
	}

	const excluded = new Set<ImportItem>();
	// Count new entries only after resolving corrections and unverified matches.
	for (const { item, film, match, place, counted, expected } of pending) {
		const found = findReplaced(
			film,
			match,
			place,
			item.kind === 'review' ? 'review' : item.kind,
			item.source,
			(media) =>
				importRkey({
					kind: item.kind,
					date: item.date,
					tmdbId: media.tmdbId,
					creativeWorkType: media.creativeWorkType
				}),
			expected
		);
		if (found === 'changed') {
			leaveOut(item.title);
			excluded.add(item);
		} else if (found) {
			item.replaces = found;
			counts.corrected++;
		} else {
			counts[counted]++;
			preview(counted, item);
			if (item.kind === 'review' && item.text) counts.reviews++;
		}
	}

	/**
	 * Adds the films a list is missing. A new list gets the films in order;
	 * an existing one keeps its order (see `writeImportBatch`).
	 */
	function addList(
		ref: ImportListRef,
		films: (LetterboxdFilm & { note?: string })[],
		current: ExistingList | undefined,
		meta: { description: string; tags: string[] }
	) {
		const list: ImportListRef = current ? { ...ref, uri: current.uri } : ref;
		const entries: ImportListEntry[] = [];
		const order: Array<string | number> = [];
		const ids = new Set<string>();
		const place = current ? `list:${current.uri}` : '';
		const listPending: { entry: ImportListEntry; film: LetterboxdFilm; match: FilmMatch }[] = [];
		// A list the import made before and the person deleted since stays deleted.
		const listKey = importRkey({ kind: 'list', list });
		const favorites = list.listType === 'favorites';
		// The original Favorites key used the import date, not an export date.
		const deleted =
			!current &&
			(imported.has(listKey) ||
				(favorites &&
					[...imported].some((rkey) => {
						const date = tidDate(rkey);
						return date && importRkey({ kind: 'list', list: { ...list, date } }) === rkey;
					})));
		if (!current && (pendingKeys.has(listKey) || (favorites && pendingSources.has('favorites')))) {
			leaveOut(list.name);
			return { entries, added: 0 };
		}
		if (current) noteKnown(importRkey({ kind: 'list', list: ref }));
		for (const film of films) {
			if (current) occupy(place, film);
			const match = resolve(film);
			if (!match) continue;
			const media = mediaOf(match);
			if (current) want(place, media);
			const id = mediaId(media);
			if (ids.has(id)) continue;
			ids.add(id);
			const have = current?.items[id];
			const source = sourceKey(favorites ? 'favorite' : `list:${listKey}`, film);
			const key = { kind: 'listItem' as const, list, ...media, source };
			if (uncertain(importRkey(key), source, match.title)) {
				ids.delete(id);
				continue;
			}
			if (have) {
				order.push(have);
				noteKnown(importRkey(key));
				continue;
			}
			if (deleted) {
				counts.removed++;
				continue;
			}
			if (wasRemoved(key, match)) {
				ids.delete(id);
				continue;
			}
			order.push(orderEntry(media));
			const entry: ImportListEntry = {
				kind: 'listItem',
				list,
				source,
				...media,
				date: list.date,
				note: film.note ?? ''
			};
			entries.push(entry);
			if (current) listPending.push({ entry, film, match });
		}
		counts.existing += deleted ? 0 : ids.size - entries.length;
		if (entries.length === 0) return { entries, added: 0 };

		const record: ImportListRecord = {
			kind: 'list',
			list,
			...meta,
			itemOrder: order,
			...(favorites ? { source: 'favorites' } : {})
		};
		for (const { entry, film, match } of listPending) {
			const found = findReplaced(
				film,
				match,
				place,
				place,
				entry.source,
				(media) => importRkey({ kind: 'listItem', list, ...media }),
				[expectedListEntry(entry)]
			);
			if (found === 'changed') {
				leaveOut(entry.title);
				excluded.add(entry);
				continue;
			}
			if (!found) continue;
			entry.replaces = found;
			(record.replaced ??= []).push({ uri: stored(found.rkey), entry: orderEntry(entry) });
			counts.corrected++;
		}
		const kept = entries.filter((entry) => !excluded.has(entry));
		if (!kept.length) return { entries: kept, added: 0 };
		const omitted = new Set(entries.filter((entry) => excluded.has(entry)).map(orderEntry));
		record.itemOrder = order.filter((entry) => !omitted.has(entry));
		if (!current) {
			items.push(record, ...kept);
		} else if (current.itemOrder?.length || Object.keys(current.items).length === 0) {
			// After its films: the import reads the list's order again then and
			// adds the films that were saved.
			items.push(...kept, record);
		} else {
			// An existing list without an order keeps having none.
			items.push(...kept);
		}
		return { entries: kept, added: kept.filter((entry) => !entry.replaces).length };
	}

	function stored(rkey: string) {
		return importedRecords.get(rkey)!.uri;
	}

	const favorites = { added: 0, skipped: false };
	if (data.favorites.length > 0) {
		const current = existing.lists?.find((list) => list.listType === FAVORITES_LIST.listType);
		const have = Object.keys(current?.items ?? {});
		const wantedFavorites = new Set(
			data.favorites.flatMap((film) => {
				const match = matches[filmKey(film)];
				return match ? [mediaId(match)] : [];
			})
		);
		const theirs = have.filter((id) => !wantedFavorites.has(id));
		// Films an earlier import put there for a favourite that now matches differently.
		const replaceable = theirs.every((id) => {
			const uri = current!.items[id];
			const record = [...importedRecords.values()].find((stored) => stored.uri === uri);
			return record?.verified === true;
		});
		if (have.length > 0 && theirs.length > 0 && !replaceable) {
			// They have favourites of their own: keep them.
			favorites.skipped = true;
		} else {
			const result = addList({ ...FAVORITES_LIST, date: today }, data.favorites, current, {
				description: '',
				tags: []
			});
			favorites.added = result.added;
			for (const entry of result.entries) if (!entry.replaces) preview('favorites', entry);
		}
	}

	// Two Letterboxd lists with the same name become one list here.
	const byName = new Map<string, (typeof data.lists)[number]>();
	for (const list of data.lists) {
		const key = normalizeName(truncateBytes(list.name.trim(), LIST_NAME_BYTES));
		const same = byName.get(key);
		if (same) byName.set(key, { ...same, films: [...same.films, ...list.films] });
		else byName.set(key, list);
	}

	const lists: ListSummary[] = [];
	// Lists an earlier import made are theirs first, so a list renamed to
	// another one's name isn't taken for that one too.
	const claimedLists = new Set<string>();
	const madeBy = new Map<string, ExistingList>();
	for (const list of byName.values()) {
		const name = truncateBytes(list.name.trim(), LIST_NAME_BYTES);
		const madeRkey = importRkey({ kind: 'list', list: { name, date: list.date } });
		const made = existing.lists?.find((candidate) => candidate.uri.endsWith(`/${madeRkey}`));
		if (made) {
			madeBy.set(madeRkey, made);
			claimedLists.add(made.uri);
		}
	}
	for (const list of byName.values()) {
		const name = truncateBytes(list.name.trim(), LIST_NAME_BYTES);
		// The list an earlier import made (even if renamed since), else one with the same name.
		const madeRkey = importRkey({ kind: 'list', list: { name, date: list.date } });
		const current =
			madeBy.get(madeRkey) ??
			existing.lists?.find(
				(candidate) =>
					!claimedLists.has(candidate.uri) &&
					isPlainList(candidate) &&
					!candidate.otherMedia &&
					normalizeName(candidate.name) === normalizeName(name)
			);
		if (current) claimedLists.add(current.uri);
		const films = list.films.slice(0, MAX_LIST_ITEMS);
		const { entries, added } = addList({ name, date: list.date }, films, current, {
			description: truncateBytes(list.description, LIST_DESCRIPTION_BYTES),
			tags: list.tags
		});
		if (added > 0) {
			const fresh = entries.filter((entry) => !entry.replaces);
			lists.push({
				name,
				added,
				total: films.length,
				existing: Boolean(current),
				capped: list.films.length - films.length,
				films: fresh.slice(0, 8).map(({ tmdbId, creativeWorkType, title, posterUrl }) => ({
					tmdbId,
					...(creativeWorkType ? { creativeWorkType } : {}),
					title,
					...(posterUrl ? { posterUrl } : {})
				}))
			});
		}
	}

	return {
		items: items.filter((item) => !excluded.has(item)),
		leftOut,
		counts,
		favorites,
		previews,
		unresolvedFavorites: data.unresolvedFavorites,
		lists,
		unmatched: [...unmatched.values()],
		known: [...known]
	};
}
