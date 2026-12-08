import { filmKey, type LetterboxdExport, type LetterboxdFilm } from './export';

export const FAVORITES_LIST = { name: 'Favorites', listType: 'favorites' } as const;

export const MATCH_BATCH_SIZE = 20;
/** applyWrites allows more, but small batches keep progress fine-grained and under PDS write limits. */
export const IMPORT_BATCH_SIZE = 25;

/** A TMDB movie a Letterboxd film was matched to. */
export type FilmMatch = {
	tmdbId: number;
	title: string;
	posterUrl?: string;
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
	/** The favourites list and lists without a list type. */
	lists?: ExistingList[];
};

export type ListSummary = { name: string; added: number; total: number; existing: boolean };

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
	/** Favourite film links that appear nowhere else in the export. */
	unresolvedFavorites: string[];
	/** Lists that get new films. */
	lists: ListSummary[];
	unmatched: LetterboxdFilm[];
};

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
		existing: 0
	};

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
			return false;
		}
		reviews.add(key);
		items.push(item);
		if (item.text) counts.reviews++;
		return true;
	}

	function addListItem(item: ImportListItem) {
		const seen = seenIn[item.kind];
		const id = String(item.tmdbId);
		if (seen.has(id)) {
			counts.existing++;
			return;
		}
		seen.add(id);
		items.push(item);
		counts[item.kind]++;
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
		if (added) counts.diary++;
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
		if (added) counts.ratings++;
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
		for (const film of films) {
			const match = resolve(film);
			if (!match || ids.has(String(match.tmdbId))) continue;
			ids.add(String(match.tmdbId));
			const have = current?.items[String(match.tmdbId)];
			if (have) {
				order.push(have);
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
		counts.existing += ids.size - entries.length;
		if (entries.length === 0) return 0;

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
		return entries.length;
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
			});
		} else {
			favorites.added = addList({ ...FAVORITES_LIST, date: today }, data.favorites, current, {
				description: '',
				tags: []
			});
		}
	}

	// Two Letterboxd lists with the same name become one list here.
	const byName = new Map<string, (typeof data.lists)[number]>();
	for (const list of data.lists) {
		const key = list.name.trim().slice(0, 100);
		const same = byName.get(key);
		if (same) byName.set(key, { ...same, films: [...same.films, ...list.films] });
		else byName.set(key, list);
	}

	const lists: ListSummary[] = [];
	for (const list of byName.values()) {
		const name = list.name.slice(0, 100);
		const current = existing.lists?.find(
			(candidate) => !candidate.listType && candidate.name.trim() === name.trim()
		);
		const added = addList({ name, date: list.date }, list.films, current, {
			description: list.description.slice(0, 500),
			tags: list.tags
		});
		if (added > 0) {
			lists.push({ name, added, total: list.films.length, existing: Boolean(current) });
		}
	}

	return {
		items,
		counts,
		favorites,
		unresolvedFavorites: data.unresolvedFavorites,
		lists,
		unmatched: [...unmatched.values()]
	};
}
