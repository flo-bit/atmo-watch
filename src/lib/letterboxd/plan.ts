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

/** A film in a list's planned order (see `ImportListRecord.itemOrder`). */
export function orderEntry(media: MediaRef): number | string {
	return media.creativeWorkType === 'tv_show' ? `tv_show:${media.tmdbId}` : media.tmdbId;
}

/**
 * A record an earlier import wrote for another film where this entry
 * belongs (the match was wrong). Writing this entry deletes it, if it still
 * holds that film.
 */
export type ImportReplaced = {
	collection: 'review' | 'listItem';
	rkey: string;
	tmdbId: number;
	creativeWorkType: string;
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
	isRevisit?: boolean;
	textLength?: number;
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

function isFilm(record: ImportedRecord) {
	return record.creativeWorkType === 'movie' || record.creativeWorkType === 'tv_show';
}

function storedMediaId(record: ImportedRecord) {
	return record.creativeWorkType === 'tv_show' ? `tv_show:${record.tmdbId}` : record.tmdbId;
}

const STOP_WORDS = new Set(['the', 'and', 'for', 'from', 'with']);

function words(title: string) {
	return new Set(
		title
			.normalize('NFKD')
			.replace(/[\u0300-\u036f]/g, '')
			.toLocaleLowerCase('en-US')
			.split(/[^\p{L}\p{N}]+/u)
			.filter((word) => word.length >= 3 && !STOP_WORDS.has(word))
	);
}

/** Words two titles share: whether a stored match could have been meant for this film. */
function sharedWords(left: string, right: string) {
	const other = words(right);
	return [...words(left)].filter((word) => other.has(word)).length;
}

function replaced(record: ImportedRecord): ImportReplaced {
	return {
		collection: record.slot === 'review' ? 'review' : 'listItem',
		rkey: record.rkey,
		tmdbId: Number(record.tmdbId),
		creativeWorkType: record.creativeWorkType
	};
}

type Candidate = {
	item: ImportReview | ImportListItem | ImportListEntry;
	/** The film's name on Letterboxd. */
	name: string;
	slot: string;
	/** The count it was added to, which a correction is taken out of. */
	counted?: 'diary' | 'ratings' | 'watched' | 'watchlist' | 'liked';
};

/**
 * Pairs new entries with records an earlier import wrote in the same place
 * (same kind, same date, or the same list) for a film the export no longer
 * matches there, when the stored title shares a word with the film's name.
 * Each pair replaces the old record with the new one.
 */
function pairCorrections(
	candidates: Candidate[],
	orphans: ImportedRecord[],
	sameDate: boolean
): number {
	const used = new Set<string>();
	let paired = 0;
	for (const candidate of candidates) {
		let best: ImportedRecord | undefined;
		let bestScore = 0;
		for (const orphan of orphans) {
			if (used.has(orphan.rkey) || orphan.slot !== candidate.slot) continue;
			if (sameDate && orphan.date !== candidate.item.date) continue;
			const score = sharedWords(candidate.name, orphan.title);
			if (score > bestScore) {
				best = orphan;
				bestScore = score;
			}
		}
		if (!best) continue;
		used.add(best.rkey);
		candidate.item.replaces = replaced(best);
		paired++;
	}
	return paired;
}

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
 * On a re-run, records an earlier import wrote for a film that now matches
 * differently are replaced, and its reviews get the current rating.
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
		updated: 0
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
	const imported = new Set(existing.imported ?? []);
	const present = new Set(existing.rkeys ?? []);
	const importedRecords = new Map(
		(existing.importedRecords ?? [])
			.filter((record) => imported.has(record.rkey))
			.map((record) => [record.rkey, record])
	);
	/** Earlier records already being replaced. */
	const claimed = new Set<string>();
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

	/** New entries that may replace a wrong earlier match, and what each slot holds now. */
	const candidates: Candidate[] = [];
	const wanted = new Set<string>();
	function want(slot: string, media: MediaRef, date?: string) {
		wanted.add(
			slot === 'review' ? `review|${reviewKey(mediaId(media), date!)}` : `${slot}|${mediaId(media)}`
		);
	}
	function isWanted(record: ImportedRecord) {
		if (!isFilm(record)) return true;
		return record.slot === 'review'
			? wanted.has(`review|${reviewKey(storedMediaId(record), record.date)}`)
			: wanted.has(`${record.slot}|${storedMediaId(record)}`);
	}
	function candidate(
		item: Candidate['item'],
		film: LetterboxdFilm,
		match: FilmMatch,
		slot: string,
		counted: Candidate['counted']
	) {
		// A best guess never replaces anything.
		if (match.doubtful || importedRecords.size === 0) return;
		candidates.push({ item, name: film.name, slot, counted });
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

	/** `diaryRating`: what an earlier import wrote, before current ratings were used. */
	function addReview(
		item: ImportReview,
		film: LetterboxdFilm,
		match: FilmMatch,
		counted: 'diary' | 'ratings',
		diaryRating = item.rating
	) {
		want('review', item, item.date);
		const key = reviewKey(mediaId(item), item.date);
		if (reviews.has(key)) {
			const rkey = importRkey(item);
			const stored = importedRecords.get(rkey);
			if (
				stored &&
				stored.rating === diaryRating &&
				stored.rating !== item.rating &&
				item.rating > 0
			) {
				// Still the diary rating an earlier import gave it: now the current one.
				items.push({
					kind: 'rating',
					tmdbId: item.tmdbId,
					...(item.creativeWorkType ? { creativeWorkType: item.creativeWorkType } : {}),
					rkey,
					title: item.title,
					...(item.posterUrl ? { posterUrl: item.posterUrl } : {}),
					date: item.date,
					rating: item.rating,
					from: stored.rating
				});
				counts.updated++;
			} else {
				counts.existing++;
			}
			noteKnown(rkey);
			return false;
		}
		reviews.add(key);
		if (wasRemoved(item)) return false;
		if (diaryRating === 0 && !item.text && item.rating > 0) {
			// An earlier import marked this unrated diary row as watched; it has
			// the current rating now, so the review takes the marker's place.
			const marker = importedRecords.get(importRkey({ ...item, kind: 'watched' }));
			if (marker && marker.slot === 'watched') {
				claimed.add(marker.rkey);
				items.push({ ...item, replaces: replaced(marker) });
				counts.updated++;
				return true;
			}
		}
		items.push(item);
		candidate(item, film, match, 'review', counted);
		if (item.text) counts.reviews++;
		counts[counted]++;
		preview(counted, item);
		return true;
	}

	function addListItem(item: ImportListItem, film: LetterboxdFilm, match: FilmMatch) {
		want(item.kind, item);
		const seen = seenIn[item.kind];
		const id = mediaId(item);
		if (seen.has(id)) {
			counts.existing++;
			noteKnown(importRkey(item));
			return;
		}
		seen.add(id);
		if (wasRemoved(item)) return;
		items.push(item);
		candidate(item, film, match, item.kind, item.kind);
		counts[item.kind]++;
		preview(item.kind, item);
	}

	// The latest diary row of each film carries its current rating (ratings.csv).
	const currentRating = new Map(data.ratings.map((entry) => [filmKey(entry), entry.rating]));
	const latestLog = new Map<string, (typeof data.logs)[number]>();
	for (const log of data.logs) {
		const key = filmKey(log);
		const latest = latestLog.get(key);
		if (!latest || log.watchedDate >= latest.watchedDate) latestLog.set(key, log);
	}

	for (const log of data.logs) {
		const key = filmKey(log);
		logged.add(key);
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
		const match = resolve(entry);
		if (!match) continue;
		addListItem({ kind: 'watched', ...mediaOf(match), date: entry.date }, entry, match);
	}

	for (const entry of data.watchlist) {
		const match = resolve(entry);
		if (!match) continue;
		addListItem({ kind: 'watchlist', ...mediaOf(match), date: entry.date }, entry, match);
	}

	for (const entry of data.liked) {
		const match = resolve(entry);
		if (!match) continue;
		addListItem({ kind: 'liked', ...mediaOf(match), date: entry.date }, entry, match);
	}

	// Earlier imports' records for films the export no longer matches there.
	const orphans = [...importedRecords.values()].filter(
		(record) => !record.slot.startsWith('list:') && !claimed.has(record.rkey) && !isWanted(record)
	);
	pairCorrections(candidates, orphans, true);
	for (const { item, counted } of candidates) {
		if (!item.replaces) continue;
		// Counted as a correction, not as something new.
		counts.corrected++;
		if (counted) {
			counts[counted]--;
			previews[counted] = previews[counted].filter((film) => mediaId(film) !== mediaId(item));
		}
		if (item.kind === 'review' && item.text) counts.reviews--;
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
		const listCandidates: Candidate[] = [];
		// A list the import made before and the person deleted since stays deleted.
		const deleted = !current && imported.has(importRkey({ kind: 'list', list }));
		if (current) noteKnown(importRkey({ kind: 'list', list: ref }));
		for (const film of films) {
			const match = resolve(film);
			if (!match) continue;
			const media = mediaOf(match);
			const id = mediaId(media);
			if (ids.has(id)) continue;
			ids.add(id);
			const have = current?.items[id];
			const key = { kind: 'listItem' as const, list, ...media };
			if (have) {
				order.push(have);
				noteKnown(importRkey(key));
				continue;
			}
			if (deleted) {
				counts.removed++;
				continue;
			}
			if (wasRemoved(key)) {
				ids.delete(id);
				continue;
			}
			order.push(orderEntry(media));
			const entry: ImportListEntry = {
				kind: 'listItem',
				list,
				...media,
				date: list.date,
				note: film.note ?? ''
			};
			entries.push(entry);
			if (current && !match.doubtful) {
				listCandidates.push({ item: entry, name: film.name, slot: `list:${current.uri}` });
			}
		}
		counts.existing += deleted ? 0 : ids.size - entries.length;
		if (entries.length === 0) return { entries, added: 0 };

		const record: ImportListRecord = { kind: 'list', list, ...meta, itemOrder: order };
		if (current && listCandidates.length > 0) {
			const slot = `list:${current.uri}`;
			const listOrphans = [...importedRecords.values()].filter(
				(stored) => stored.slot === slot && isFilm(stored) && !ids.has(storedMediaId(stored))
			);
			if (pairCorrections(listCandidates, listOrphans, false) > 0) {
				record.replaced = listCandidates.flatMap(({ item }) =>
					item.replaces ? [{ uri: stored(item.replaces.rkey), entry: orderEntry(item) }] : []
				);
				counts.corrected += record.replaced.length;
			}
		}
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
		return { entries, added: entries.filter((entry) => !entry.replaces).length };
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
			return record !== undefined;
		});
		if (have.length > 0 && theirs.length > 0 && !replaceable) {
			// They have favourites of their own: keep them.
			favorites.skipped = true;
		} else {
			favorites.added = addList({ ...FAVORITES_LIST, date: today }, data.favorites, current, {
				description: '',
				tags: []
			}).added;
		}
		if (favorites.added > 0) {
			for (const film of data.favorites) {
				const match = matches[filmKey(film)];
				if (match && !skip.has(filmKey(film))) preview('favorites', mediaOf(match));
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
