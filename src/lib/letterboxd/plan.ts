import { filmKey, type LetterboxdExport, type LetterboxdFilm } from './export';
import { importRkey } from './keys';
import { normalizeName, truncateBytes } from './text';

export const FAVORITES_LIST = { name: 'Favorites', listType: 'favorites' } as const;

export const MATCH_BATCH_SIZE = 20;
/** applyWrites allows more, but small batches keep progress fine-grained and under PDS write limits. */
export const IMPORT_BATCH_SIZE = 25;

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
};

/** A movie or show by TMDB id; a movie unless it says otherwise. */
export type MediaRef = { tmdbId: number; creativeWorkType?: 'tv_show' };

/** How the import tells titles apart: the TMDB id for a movie, `tv_show:<id>` for a show. */
export function mediaId(media: MediaRef) {
	return media.creativeWorkType === 'tv_show' ? `tv_show:${media.tmdbId}` : String(media.tmdbId);
}

export type ImportReview = MediaRef & {
	kind: 'review';
	/** Later watches of this title on the same day. The first keeps its original key. */
	occurrence?: number;
	title: string;
	posterUrl?: string;
	/** YYYY-MM-DD */
	date: string;
	/** 1–10, or 0 for a written review without a rating. */
	rating: number;
	isRevisit: boolean;
	text: string;
	tags: string[];
};

export type ImportListItem = MediaRef & {
	kind: 'watched' | 'watchlist' | 'liked';
	/** An unrated diary watch, rather than a single watched marker. */
	diary?: true;
	occurrence?: number;
	title: string;
	posterUrl?: string;
	/** YYYY-MM-DD */
	date: string;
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
	/** Existing items have no order. Do not put new ones ahead of them. */
	keepUnordered?: true;
};

/** Creates a list. Its entries follow in export order. */
export type ImportListRecord = {
	kind: 'list';
	list: ImportListRef;
	description: string;
	tags: string[];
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
};

export type ImportItem = ImportReview | ImportListItem | ImportListRecord | ImportListEntry;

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

/** What the person already has, so a re-run skips it. */
export type ExistingState = {
	/** `${mediaId}|${YYYY-MM-DD}` of existing reviews. */
	reviews: string[];
	/** Dated, unrated watches, keyed like reviews. */
	unrated?: string[];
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
	/** Missing list keys still referenced by this account's list items. */
	missingParents?: string[];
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

/**
 * Turns an export into the records to write:
 * - every diary row (and review without a diary row) is a review; an unrated
 *   row without text is a dated watched-list entry. A film's latest diary
 *   row gets its current rating from ratings.csv when that differs.
 * - a rated film without a diary row is one review dated when it was rated
 * - a watched film without a diary row or rating is a watched list item
 * - the watchlist becomes watchlist items, liked films items in the Liked list
 * - the profile's favourites fill the list unless it has other titles
 * - each list becomes an ordered list; one with the same name gets only the
 *   films it is missing
 * Films in `skip`, unmatched films, and anything in `existing` are left out.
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

	const watches = new Map<string, number>();
	for (const key of [...existing.reviews, ...(existing.unrated ?? [])])
		watches.set(key, (watches.get(key) ?? 0) + 1);
	const present = new Set(existing.rkeys);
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
		existing: 0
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

	// Match exact keys first, even if the person later edited the date or title.
	// Other existing reviews cover one watch each, not every watch that day.
	const occurrences = new Map<string, number>();
	const loggedMedia = new Set<string>();
	type Watch = {
		item: ImportReview | ImportListItem;
		key: string;
		counted: 'diary' | 'ratings' | 'watched';
	};
	const candidates: Watch[] = [];
	function addWatch(item: Watch['item'], counted: Watch['counted']) {
		// A second export title can match the same movie. Only diary rows
		// represent repeat watches; ratings and watched.csv are fallbacks.
		const id = mediaId(item);
		if (counted === 'ratings' && loggedMedia.has(id)) return;
		loggedMedia.add(id);
		const key = reviewKey(id, item.date);
		const slot = `${item.kind}|${key}`;
		const occurrence = occurrences.get(slot) ?? 0;
		occurrences.set(slot, occurrence + 1);
		if (occurrence) item.occurrence = occurrence;
		if (present.has(importRkey(item))) {
			counts.existing++;
			watches.set(key, (watches.get(key) ?? 0) - 1);
		} else candidates.push({ item, key, counted });
	}

	function addListItem(item: ImportListItem) {
		const seen = seenIn[item.kind];
		const id = mediaId(item);
		if (seen.has(id) || present.has(importRkey(item))) {
			counts.existing++;
			return;
		}
		seen.add(id);
		items.push(item);
		counts[item.kind]++;
		preview(item.kind, item);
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
		const match = resolve(log);
		if (!match) continue;
		const media = mediaOf(match);
		const rating = latestLog.get(key) === log ? (currentRating.get(key) ?? log.rating) : log.rating;
		if (rating === null && !log.review) {
			addWatch({ kind: 'watched', diary: true, ...media, date: log.watchedDate }, 'watched');
			continue;
		}
		addWatch(
			{
				kind: 'review',
				...media,
				date: log.watchedDate,
				rating: toTenPointRating(rating),
				isRevisit: log.rewatch,
				text: log.review,
				tags: log.tags
			},
			'diary'
		);
	}

	const rated = new Set<string>();
	for (const entry of data.ratings) {
		const key = filmKey(entry);
		rated.add(key);
		if (logged.has(key)) continue;
		const match = resolve(entry);
		if (!match) continue;
		addWatch(
			{
				kind: 'review',
				...mediaOf(match),
				date: entry.date,
				rating: toTenPointRating(entry.rating),
				isRevisit: false,
				text: '',
				tags: []
			},
			'ratings'
		);
	}

	for (const { item, key, counted } of candidates) {
		const have = watches.get(key) ?? 0;
		if (have > 0) {
			watches.set(key, have - 1);
			counts.existing++;
			continue;
		}
		items.push(item);
		counts[counted]++;
		if (item.kind === 'review' && item.text) counts.reviews++;
		preview(counted, item);
	}
	for (const entry of data.watched) {
		const key = filmKey(entry);
		if (logged.has(key) || rated.has(key)) continue;
		const match = resolve(entry);
		if (!match || loggedMedia.has(mediaId(match))) continue;
		addListItem({ kind: 'watched', ...mediaOf(match), date: entry.date });
	}

	for (const entry of data.watchlist) {
		const match = resolve(entry);
		if (!match) continue;
		addListItem({ kind: 'watchlist', ...mediaOf(match), date: entry.date });
	}

	for (const entry of data.liked) {
		const match = resolve(entry);
		if (!match) continue;
		addListItem({ kind: 'liked', ...mediaOf(match), date: entry.date });
	}

	function addList(
		ref: ImportListRef,
		films: (LetterboxdFilm & { note?: string })[],
		current: ExistingList | undefined,
		meta: { description: string; tags: string[] }
	) {
		const list = current ? { ...ref, uri: current.uri } : ref;
		if (current && !current.itemOrder?.length && Object.keys(current.items).length)
			list.keepUnordered = true;
		const entries: ImportListEntry[] = [];
		const ids = new Set<string>();
		if (!current && present.has(importRkey({ kind: 'list', list }))) return entries;
		for (const film of films) {
			const match = resolve(film);
			if (!match) continue;
			const id = mediaId(match);
			if (ids.has(id)) continue;
			ids.add(id);
			const entry: ImportListEntry = {
				kind: 'listItem',
				list,
				...mediaOf(match),
				date: list.date,
				note: film.note ?? ''
			};
			if (current?.items[id] || present.has(importRkey(entry))) counts.existing++;
			else entries.push(entry);
		}
		if (entries.length || (!current && list.keepUnordered && ids.size)) {
			if (!current) items.push({ kind: 'list', list, ...meta });
			items.push(...entries);
		}
		return entries;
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
		if (theirs.length) favorites.skipped = true;
		else {
			const entries = addList({ ...FAVORITES_LIST, date: today }, data.favorites, current, {
				description: '',
				tags: []
			});
			favorites.added = entries.length;
			for (const entry of entries) preview('favorites', entry);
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
	const missingParents = new Set(existing.missingParents);
	// Lists an earlier import made are theirs first, so a list renamed to
	// another one's name isn't taken for that one too.
	const claimedLists = new Set<string>();
	const madeBy = new Map<string, ExistingList>();
	for (const list of byName.values()) {
		const name = truncateBytes(list.name.trim(), LIST_NAME_BYTES);
		const madeRkey = importRkey({ kind: 'list', list: { name, date: list.date } });
		const made = existing.lists?.find((candidate) => candidate.uri.endsWith(`/${madeRkey}`));
		if (made && isPlainList(made) && !made.otherMedia) {
			madeBy.set(madeRkey, made);
			claimedLists.add(made.uri);
		}
	}
	for (const list of byName.values()) {
		const name = truncateBytes(list.name.trim(), LIST_NAME_BYTES);
		// The list an earlier import made (even if renamed since), else one with the same name.
		const madeRkey = importRkey({ kind: 'list', list: { name, date: list.date } });
		// Recreate the parent at its original key so surviving items reconnect.
		const restore = missingParents.has(madeRkey);
		const current = restore
			? undefined
			: (madeBy.get(madeRkey) ??
				existing.lists?.find(
					(candidate) =>
						!claimedLists.has(candidate.uri) &&
						isPlainList(candidate) &&
						!candidate.otherMedia &&
						normalizeName(candidate.name) === normalizeName(name)
				));
		if (current) claimedLists.add(current.uri);
		const films = list.films.slice(0, MAX_LIST_ITEMS);
		const before = items.length;
		const entries = addList(
			{ name, date: list.date, ...(restore ? { keepUnordered: true } : {}) },
			films,
			current,
			{
				description: truncateBytes(list.description, LIST_DESCRIPTION_BYTES),
				tags: list.tags
			}
		);
		if (items.length > before) {
			lists.push({
				name,
				added: entries.length,
				total: films.length,
				existing: Boolean(current),
				capped: list.films.length - films.length,
				films: entries
					.slice(0, PREVIEW_SIZE)
					.map(({ tmdbId, creativeWorkType, title, posterUrl }) => ({
						tmdbId,
						...(creativeWorkType ? { creativeWorkType } : {}),
						title,
						...(posterUrl ? { posterUrl } : {})
					}))
			});
		}
	}

	return {
		items,
		counts,
		favorites,
		previews,
		unresolvedFavorites: data.unresolvedFavorites,
		lists,
		unmatched: [...unmatched.values()]
	};
}
