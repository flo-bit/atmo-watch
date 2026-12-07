import { parseCsvRecords } from './csv';
import { readZipTextFiles } from './zip';

/** A film as Letterboxd names it: title plus release year. */
export type LetterboxdFilm = { name: string; year: number | null };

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

export type LetterboxdExport = {
	logs: LetterboxdLog[];
	ratings: LetterboxdRating[];
	watched: LetterboxdDated[];
	watchlist: LetterboxdDated[];
	likes: number;
};

const FILES = [
	'diary.csv',
	'reviews.csv',
	'ratings.csv',
	'watched.csv',
	'watchlist.csv',
	'likes/films.csv'
];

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
	return name ? { name, year: parseYear(row['Year']) } : null;
}

function dated(rows: Record<string, string>[]) {
	return rows.flatMap((row): LetterboxdDated[] => {
		const base = film(row);
		const date = parseDate(row['Date']);
		return base && date ? [{ ...base, date }] : [];
	});
}

/** Finds files whether the zip has them at the root or inside one folder. */
function pick(files: Map<string, string>, name: string) {
	for (const [path, content] of files) {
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

	const ratings = read('ratings.csv').flatMap((row): LetterboxdRating[] => {
		const base = film(row);
		const date = parseDate(row['Date']);
		const rating = parseRating(row['Rating']);
		return base && date && rating ? [{ ...base, date, rating }] : [];
	});

	return {
		logs,
		ratings,
		watched: dated(read('watched.csv')),
		watchlist: dated(read('watchlist.csv')),
		likes: read('likes/films.csv').length
	};
}

export async function readLetterboxdExport(data: ArrayBuffer | Uint8Array) {
	let files: Map<string, string>;
	try {
		files = await readZipTextFiles(data, (path) =>
			FILES.some((name) => path === name || path.endsWith(`/${name}`))
		);
	} catch {
		throw new LetterboxdExportError('Could not open this file. Pick the .zip from Letterboxd.');
	}
	return parseLetterboxdFiles(files);
}
