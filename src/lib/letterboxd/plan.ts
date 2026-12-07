import { filmKey, type LetterboxdExport, type LetterboxdFilm } from './export';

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
	kind: 'watched' | 'watchlist';
	tmdbId: number;
	title: string;
	posterUrl?: string;
	/** YYYY-MM-DD */
	date: string;
};

export type ImportItem = ImportReview | ImportListItem;

/** What the person already has, so a re-run skips it. */
export type ExistingState = {
	/** `${tmdbId}|${YYYY-MM-DD}` of existing movie reviews. */
	reviews: string[];
	/** tmdbIds already in the watched list. */
	watched: string[];
	/** tmdbIds already in the watchlist. */
	watchlist: string[];
};

export type ImportPlan = {
	items: ImportItem[];
	counts: {
		diary: number;
		ratings: number;
		reviews: number;
		watched: number;
		watchlist: number;
		existing: number;
	};
	unmatched: LetterboxdFilm[];
	likes: number;
};

export function reviewKey(tmdbId: number | string, date: string) {
	return `${tmdbId}|${date.slice(0, 10)}`;
}

/** Every distinct film in the export, for matching. */
export function exportFilms(data: LetterboxdExport): LetterboxdFilm[] {
	const films = new Map<string, LetterboxdFilm>();
	for (const film of [...data.logs, ...data.ratings, ...data.watched, ...data.watchlist]) {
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
 * - the watchlist becomes watchlist items
 * Films in `skip`, unmatched films, and anything in `existing` are left out.
 */
export function planImport(
	data: LetterboxdExport,
	matches: Record<string, FilmMatch | null>,
	existing: ExistingState = { reviews: [], watched: [], watchlist: [] },
	skip: ReadonlySet<string> = new Set()
): ImportPlan {
	const items: ImportItem[] = [];
	const unmatched = new Map<string, LetterboxdFilm>();
	const reviews = new Set(existing.reviews);
	const watched = new Set(existing.watched);
	const watchlist = new Set(existing.watchlist);
	const logged = new Set<string>();
	const counts = { diary: 0, ratings: 0, reviews: 0, watched: 0, watchlist: 0, existing: 0 };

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
		const seen = item.kind === 'watched' ? watched : watchlist;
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

	return { items, counts, unmatched: [...unmatched.values()], likes: data.likes };
}
