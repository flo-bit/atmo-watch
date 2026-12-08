import { filmKey, type LetterboxdExport, type LetterboxdFilm } from './export';
import { importRkey } from './keys';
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

/** A TMDB movie a Letterboxd film was matched to. */
export type FilmMatch = {
	tmdbId: number;
	title: string;
	posterUrl?: string;
	/** Release year, when TMDB has one. */
	year?: number;
	/** Not the same title and year: a best guess worth a second look. */
	doubtful?: true;
	/** Picked by hand. */
	manual?: true;
};

export type ImportReview = {
	kind: 'review';
	tmdbId: number;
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

export type ImportListItem = {
	kind: 'watched' | 'watchlist' | 'liked';
	tmdbId: number;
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
};

/** Creates a list, or adds the new films to the order of an existing one. */
export type ImportListRecord = {
	kind: 'list';
	list: ImportListRef;
	description: string;
	tags: string[];
	/**
	 * The films in Letterboxd's order: item URIs, or the TMDB id of an item
	 * this import creates.
	 */
	itemOrder: Array<string | number>;
};

/** A film in an imported list (or the favourites). */
export type ImportListEntry = {
	kind: 'listItem';
	list: ImportListRef;
	tmdbId: number;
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
	/** tmdbId → item URI */
	items: Record<string, string>;
};

/** What the person already has, so a re-run skips it. */
export type ExistingState = {
	/** `${tmdbId}|${YYYY-MM-DD}` of existing movie reviews. */
	reviews: string[];
	/** tmdbIds already in the watched list. */
	watched: string[];
	/** tmdbIds already in the watchlist. */
	watchlist: string[];
	/** tmdbIds already in the Liked list. */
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
};

export type PreviewFilm = { tmdbId: number; title: string; posterUrl?: string };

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

export function reviewKey(tmdbId: number | string, date: string) {
	return `${tmdbId}|${date.slice(0, 10)}`;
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

/**
 * Turns an export into the records to write:
 * - every diary row (and review without a diary row) is a review; an unrated
 *   row without text only marks the film as watched
 * - a rated film without a diary row is one review dated when it was rated
 * - a watched film without a diary row or rating is a watched list item
 * - the watchlist becomes watchlist items, liked films items in the Liked list
 * - the profile's favourite films fill the favourites list, if it is empty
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

	const reviews = new Set(existing.reviews);
	const seenIn = {
		watched: new Set(existing.watched),
		watchlist: new Set(existing.watchlist),
		liked: new Set(existing.liked ?? [])
	};
	const logged = new Set<string>();
	const counts = {
		diary: 0,
		ratings: 0,
		reviews: 0,
		watched: 0,
		watchlist: 0,
		liked: 0,
		existing: 0,
		removed: 0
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
		if (list.length >= PREVIEW_SIZE || list.some((other) => other.tmdbId === film.tmdbId)) return;
		list.push({
			tmdbId: film.tmdbId,
			title: film.title,
			...(film.posterUrl ? { posterUrl: film.posterUrl } : {})
		});
	}
	const imported = new Set(existing.imported ?? []);
	const present = new Set(existing.rkeys ?? []);
	const known = new Set<string>();
	/** Remembers `rkey` as imported when the record with that key is here. */
	function noteKnown(rkey: string) {
		if (present.has(rkey) && !imported.has(rkey)) known.add(rkey);
	}

	/**
	 * Whether an earlier import already wrote this record: if it is gone, the
	 * person removed it and it stays removed; if it is there (perhaps edited),
	 * it is already imported.
	 */
	function wasRemoved(key: Parameters<typeof importRkey>[0]) {
		if (imported.size === 0) return false;
		const rkey = importRkey(key);
		if (!imported.has(rkey)) return false;
		if (present.has(rkey)) counts.existing++;
		else counts.removed++;
		return true;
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

	function addReview(item: ImportReview) {
		const key = reviewKey(item.tmdbId, item.date);
		if (reviews.has(key)) {
			counts.existing++;
			noteKnown(importRkey(item));
			return false;
		}
		reviews.add(key);
		if (wasRemoved(item)) return false;
		items.push(item);
		if (item.text) counts.reviews++;
		return true;
	}

	function addListItem(item: ImportListItem) {
		const seen = seenIn[item.kind];
		const id = String(item.tmdbId);
		if (seen.has(id)) {
			counts.existing++;
			noteKnown(importRkey(item));
			return;
		}
		seen.add(id);
		if (wasRemoved(item)) return;
		items.push(item);
		counts[item.kind]++;
		preview(item.kind, item);
	}

	for (const log of data.logs) {
		logged.add(filmKey(log));
		const match = resolve(log);
		if (!match) continue;
		const media = { tmdbId: match.tmdbId, title: match.title, posterUrl: match.posterUrl };
		if (log.rating === null && !log.review) {
			addListItem({ kind: 'watched', ...media, date: log.watchedDate });
			continue;
		}
		const added = addReview({
			kind: 'review',
			...media,
			date: log.watchedDate,
			rating: toTenPointRating(log.rating),
			isRevisit: log.rewatch,
			text: log.review,
			tags: log.tags
		});
		if (added) {
			counts.diary++;
			preview('diary', media);
		}
	}

	const rated = new Set<string>();
	for (const entry of data.ratings) {
		const key = filmKey(entry);
		rated.add(key);
		if (logged.has(key)) continue;
		const match = resolve(entry);
		if (!match) continue;
		const added = addReview({
			kind: 'review',
			tmdbId: match.tmdbId,
			title: match.title,
			posterUrl: match.posterUrl,
			date: entry.date,
			rating: toTenPointRating(entry.rating),
			isRevisit: false,
			text: '',
			tags: []
		});
		if (added) {
			counts.ratings++;
			preview('ratings', match);
		}
	}

	for (const entry of data.watched) {
		const key = filmKey(entry);
		if (logged.has(key) || rated.has(key)) continue;
		const match = resolve(entry);
		if (!match) continue;
		addListItem({
			kind: 'watched',
			tmdbId: match.tmdbId,
			title: match.title,
			posterUrl: match.posterUrl,
			date: entry.date
		});
	}

	for (const entry of data.watchlist) {
		const match = resolve(entry);
		if (!match) continue;
		addListItem({
			kind: 'watchlist',
			tmdbId: match.tmdbId,
			title: match.title,
			posterUrl: match.posterUrl,
			date: entry.date
		});
	}

	for (const entry of data.liked) {
		const match = resolve(entry);
		if (!match) continue;
		addListItem({
			kind: 'liked',
			tmdbId: match.tmdbId,
			title: match.title,
			posterUrl: match.posterUrl,
			date: entry.date
		});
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
		// A list the import made before and the person deleted since stays deleted.
		const deleted = !current && imported.has(importRkey({ kind: 'list', list }));
		if (current) noteKnown(importRkey({ kind: 'list', list: ref }));
		for (const film of films) {
			const match = resolve(film);
			if (!match || ids.has(String(match.tmdbId))) continue;
			ids.add(String(match.tmdbId));
			const have = current?.items[String(match.tmdbId)];
			if (have) {
				order.push(have);
				noteKnown(importRkey({ kind: 'listItem', list, tmdbId: match.tmdbId }));
				continue;
			}
			if (deleted) {
				counts.removed++;
				continue;
			}
			if (wasRemoved({ kind: 'listItem', list, tmdbId: match.tmdbId })) {
				ids.delete(String(match.tmdbId));
				continue;
			}
			order.push(match.tmdbId);
			entries.push({
				kind: 'listItem',
				list,
				tmdbId: match.tmdbId,
				title: match.title,
				...(match.posterUrl ? { posterUrl: match.posterUrl } : {}),
				date: list.date,
				note: film.note ?? ''
			});
		}
		counts.existing += deleted ? 0 : ids.size - entries.length;
		if (entries.length === 0) return entries;

		const record: ImportListRecord = { kind: 'list', list, ...meta, itemOrder: order };
		if (!current) {
			items.push(record, ...entries);
		} else if (current.itemOrder?.length || Object.keys(current.items).length === 0) {
			// After its films: the import reads the list's order again then and
			// adds the films that were saved.
			items.push(...entries, record);
		} else {
			// An existing list without an order keeps having none.
			items.push(...entries);
		}
		return entries;
	}

	const favorites = { added: 0, skipped: false };
	if (data.favorites.length > 0) {
		const current = existing.lists?.find((list) => list.listType === FAVORITES_LIST.listType);
		const have = Object.keys(current?.items ?? {});
		const wanted = new Set(
			data.favorites.flatMap((film) => {
				const match = matches[filmKey(film)];
				return match ? [String(match.tmdbId)] : [];
			})
		);
		if (have.length > 0 && !have.every((id) => wanted.has(id))) {
			// They have favourites of their own: keep them.
			favorites.skipped = true;
		} else if (current && have.length > 0) {
			// Some of these favourites already (an interrupted import): add the rest.
			favorites.added = addList({ ...FAVORITES_LIST, date: today }, data.favorites, current, {
				description: '',
				tags: []
			}).length;
		} else {
			favorites.added = addList({ ...FAVORITES_LIST, date: today }, data.favorites, current, {
				description: '',
				tags: []
			}).length;
		}
		if (favorites.added > 0) {
			for (const film of data.favorites) {
				const match = matches[filmKey(film)];
				if (match && !skip.has(filmKey(film))) preview('favorites', match);
			}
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
	for (const list of byName.values()) {
		const name = truncateBytes(list.name.trim(), LIST_NAME_BYTES);
		// The list an earlier import made (even if renamed since), else one with the same name.
		const madeRkey = importRkey({ kind: 'list', list: { name, date: list.date } });
		const current =
			existing.lists?.find((candidate) => candidate.uri.endsWith(`/${madeRkey}`)) ??
			existing.lists?.find(
				(candidate) =>
					isPlainList(candidate) &&
					!candidate.otherMedia &&
					normalizeName(candidate.name) === normalizeName(name)
			);
		const films = list.films.slice(0, MAX_LIST_ITEMS);
		const entries = addList({ name, date: list.date }, films, current, {
			description: truncateBytes(list.description, LIST_DESCRIPTION_BYTES),
			tags: list.tags
		});
		if (entries.length > 0) {
			lists.push({
				name,
				added: entries.length,
				total: films.length,
				existing: Boolean(current),
				capped: list.films.length - films.length,
				films: entries.slice(0, 8).map(({ tmdbId, title, posterUrl }) => ({
					tmdbId,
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
		unmatched: [...unmatched.values()],
		known: [...known]
	};
}
