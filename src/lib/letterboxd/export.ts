import { parseCsv, parseCsvRecords } from './csv';
import { readZipTextFiles } from './zip';

/** A film as Letterboxd names it: title plus release year. */
export type LetterboxdFilm = { name: string; year: number | null; uri?: string };

export type LetterboxdLog = LetterboxdFilm & {
	/** Watched date, YYYY-MM-DD. */
	watchedDate: string;
	/** Letterboxd stars, 0.5–5, or null when unrated. */
	rating: number | null;
	rewatch: boolean;
	tags: string[];
	review: string;
};

export type LetterboxdDated = LetterboxdFilm & { date: string };
export type LetterboxdRating = LetterboxdDated & { rating: number };

export type LetterboxdListFilm = LetterboxdFilm & { position: number; note: string; uri: string };

export type LetterboxdList = {
	name: string;
	description: string;
	tags: string[];
	/** YYYY-MM-DD the list was made. */
	date: string;
	films: LetterboxdListFilm[];
};

export type LetterboxdExport = {
	logs: LetterboxdLog[];
	ratings: LetterboxdRating[];
	watched: LetterboxdDated[];
	watchlist: LetterboxdDated[];
	liked: LetterboxdDated[];
	/** The profile's favourite films, in order, found by their URI elsewhere in the export. */
	favorites: LetterboxdFilm[];
	/** Favourite film URIs that appear nowhere else in the export. */
	unresolvedFavorites: string[];
	lists: LetterboxdList[];
};

const FILES = [
	'diary.csv',
	'reviews.csv',
	'ratings.csv',
	'watched.csv',
	'watchlist.csv',
	'likes/films.csv',
	'profile.csv'
];

/** Letterboxd's copies of deleted and orphaned entries; never imported. */
const IGNORED_FOLDERS = new Set(['deleted', 'orphaned']);

function isIgnored(path: string) {
	return path.split('/').some((part) => IGNORED_FOLDERS.has(part));
}

/** `lists/<slug>.csv` at the root or inside one folder. */
function isListFile(path: string) {
	return !isIgnored(path) && /^(?:[^/]+\/)?lists\/[^/]+\.csv$/.test(path);
}

export class LetterboxdExportError extends Error {}

export function filmKey(film: LetterboxdFilm) {
	return `${film.name.trim().toLocaleLowerCase('en-US')}|${film.year ?? ''}`;
}

function parseYear(value: string | undefined) {
	const year = Number(value);
	return Number.isInteger(year) && year > 1800 && year < 3000 ? year : null;
}

function parseDate(value: string | undefined) {
	const date = value?.trim() ?? '';
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
	return Number.isNaN(Date.parse(`${date}T12:00:00.000Z`)) ? null : date;
}

function parseRating(value: string | undefined) {
	const stars = Number(value);
	if (!value?.trim() || !Number.isFinite(stars)) return null;
	const halves = Math.round(stars * 2);
	return halves >= 1 && halves <= 10 ? halves / 2 : null;
}

function parseTags(value: string | undefined) {
	return [
		...new Set(
			(value ?? '')
				.split(',')
				.map((tag) => tag.trim().slice(0, 50))
				.filter(Boolean)
		)
	];
}

function film(row: Record<string, string>): LetterboxdFilm | null {
	const name = row['Name']?.trim();
	return name ? { name, year: parseYear(row['Year']), uri: filmUri(row) } : null;
}

function dated(rows: Record<string, string>[]) {
	return rows.flatMap((row): LetterboxdDated[] => {
		const base = film(row);
		const date = parseDate(row['Date']);
		return base && date ? [{ ...base, date }] : [];
	});
}

function filmUri(row: Record<string, string>) {
	return (row['Letterboxd URI'] ?? row['URL'] ?? '').trim();
}

/**
 * One `lists/<slug>.csv`: a version line, the list's own header and row,
 * then `Position,Name,Year,URL,Description` with one row per film.
 */
export function parseLetterboxdList(text: string): LetterboxdList | null {
	const rows = parseCsv(text).map((cells) => cells.map((cell) => cell.trim()));
	const listHeader = rows.findIndex((cells) => cells[0] === 'Date' && cells.includes('Name'));
	const filmHeader = rows.findIndex((cells) => cells[0] === 'Position');
	if (listHeader < 0 || filmHeader < 0) return null;

	const record = (header: string[], cells: string[]) =>
		Object.fromEntries(header.map((key, index) => [key, cells[index] ?? '']));
	const meta = record(rows[listHeader], rows[listHeader + 1] ?? []);
	const name = meta['Name']?.trim();
	if (!name) return null;

	const seen = new Set<string>();
	const films = rows.slice(filmHeader + 1).flatMap((cells, index): LetterboxdListFilm[] => {
		const row = record(rows[filmHeader], cells);
		const base = film(row);
		if (!base || seen.has(filmKey(base))) return [];
		seen.add(filmKey(base));
		const position = Number(row['Position']);
		return [
			{
				...base,
				position: Number.isFinite(position) ? position : index + 1,
				note: row['Description']?.trim() ?? '',
				uri: filmUri(row)
			}
		];
	});
	films.sort((left, right) => left.position - right.position);

	return {
		name,
		description: meta['Description']?.trim() ?? '',
		tags: parseTags(meta['Tags']),
		date: parseDate(meta['Date']) ?? new Date().toISOString().slice(0, 10),
		films
	};
}

/** Finds files whether the zip has them at the root or inside one folder. */
function pick(files: Map<string, string>, name: string) {
	if (files.has(name)) return files.get(name);
	for (const [path, content] of files) {
		if (isIgnored(path)) continue;
		if (path === name || path.endsWith(`/${name}`)) {
			const depth = path.split('/').length - name.split('/').length;
			if (depth <= 1) return content;
		}
	}
	return undefined;
}

/**
 * Combines the export's CSV files. Every diary row is one log; reviews.csv
 * adds its text to the matching diary row (same Letterboxd URI, else same
 * film and watched date). Reviews without a diary row become logs of their own.
 */
export function parseLetterboxdFiles(files: Map<string, string>): LetterboxdExport {
	const read = (name: string) => {
		const content = pick(files, name);
		return content ? parseCsvRecords(content) : [];
	};

	const diaryRows = read('diary.csv');
	const reviewRows = read('reviews.csv');
	if (!pick(files, 'diary.csv') && !pick(files, 'watched.csv') && !pick(files, 'ratings.csv')) {
		throw new LetterboxdExportError('This does not look like a Letterboxd export');
	}

	const logs: LetterboxdLog[] = [];
	const byUri = new Map<string, LetterboxdLog>();
	const byFilmDate = new Map<string, LetterboxdLog[]>();

	for (const row of diaryRows) {
		const base = film(row);
		const watchedDate = parseDate(row['Watched Date']) ?? parseDate(row['Date']);
		if (!base || !watchedDate) continue;
		const log: LetterboxdLog = {
			...base,
			watchedDate,
			rating: parseRating(row['Rating']),
			rewatch: row['Rewatch']?.toLowerCase() === 'yes',
			tags: parseTags(row['Tags']),
			review: ''
		};
		logs.push(log);
		if (row['Letterboxd URI']) byUri.set(row['Letterboxd URI'], log);
		const key = `${filmKey(base)}|${watchedDate}`;
		byFilmDate.set(key, [...(byFilmDate.get(key) ?? []), log]);
	}

	for (const row of reviewRows) {
		const base = film(row);
		const text = row['Review']?.trim() ?? '';
		if (!base || !text) continue;
		const watchedDate = parseDate(row['Watched Date']) ?? parseDate(row['Date']);
		const match =
			(row['Letterboxd URI'] ? byUri.get(row['Letterboxd URI']) : undefined) ??
			(watchedDate
				? byFilmDate.get(`${filmKey(base)}|${watchedDate}`)?.find((log) => !log.review)
				: undefined);

		if (match) {
			match.review = text;
			if (match.rating === null) match.rating = parseRating(row['Rating']);
			if (match.tags.length === 0) match.tags = parseTags(row['Tags']);
		} else if (watchedDate) {
			logs.push({
				...base,
				watchedDate,
				rating: parseRating(row['Rating']),
				rewatch: row['Rewatch']?.toLowerCase() === 'yes',
				tags: parseTags(row['Tags']),
				review: text
			});
		}
	}

	// Film URIs (boxd.it short links) from the files that use them; diary and
	// reviews link to the diary entry instead.
	const byFilmUri = new Map<string, LetterboxdFilm>();
	const remember = (rows: Record<string, string>[]) => {
		for (const row of rows) {
			const base = film(row);
			const uri = filmUri(row);
			if (base && uri && !byFilmUri.has(uri)) byFilmUri.set(uri, base);
		}
		return rows;
	};

	const lists: LetterboxdList[] = [];
	for (const [path, content] of [...files].sort(([left], [right]) => left.localeCompare(right))) {
		if (!isListFile(path)) continue;
		const list = parseLetterboxdList(content);
		if (!list) continue;
		for (const entry of list.films) {
			if (entry.uri && !byFilmUri.has(entry.uri)) {
				byFilmUri.set(entry.uri, { name: entry.name, year: entry.year, uri: entry.uri });
			}
		}
		lists.push(list);
	}

	const ratings = remember(read('ratings.csv')).flatMap((row): LetterboxdRating[] => {
		const base = film(row);
		const date = parseDate(row['Date']);
		const rating = parseRating(row['Rating']);
		return base && date && rating ? [{ ...base, date, rating }] : [];
	});

	const watched = dated(remember(read('watched.csv')));
	const watchlist = dated(remember(read('watchlist.csv')));
	const liked = dated(remember(read('likes/films.csv')));

	const favorites: LetterboxdFilm[] = [];
	const unresolvedFavorites: string[] = [];
	const favoriteUris = (read('profile.csv')[0]?.['Favorite Films'] ?? '')
		.split(/[\s,]+/)
		.filter(Boolean);
	for (const uri of new Set(favoriteUris)) {
		const match = byFilmUri.get(uri);
		if (match) favorites.push(match);
		else unresolvedFavorites.push(uri);
	}

	return { logs, ratings, watched, watchlist, liked, favorites, unresolvedFavorites, lists };
}

export async function readLetterboxdExport(data: ArrayBuffer | Uint8Array) {
	let files: Map<string, string>;
	try {
		files = await readZipTextFiles(
			data,
			(path) => isListFile(path) || FILES.some((name) => path === name || path.endsWith(`/${name}`))
		);
	} catch {
		throw new LetterboxdExportError('Could not open this file. Pick the .zip from Letterboxd.');
	}
	return parseLetterboxdFiles(files);
}
