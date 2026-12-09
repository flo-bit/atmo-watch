/**
 * Matching Letterboxd films (title + year) to TMDB movies and, when no movie
 * fits, TV shows (Letterboxd lists some miniseries and TV films as films).
 * The TMDB calls are passed in, so the same rules run in the app and in
 * scripts.
 */

export type TitleResult = {
	id: number;
	title: string;
	originalTitle?: string;
	/** YYYY-MM-DD of the first release or air date. */
	date?: string;
	posterPath?: string | null;
};

export type TitleKind = 'movie' | 'tv_show';

export type TitleSearch = {
	/** `year`: any release that year (festival, premiere…), not only the first. */
	search(kind: TitleKind, query: string, year?: number): Promise<TitleResult[]>;
	alternativeTitles(kind: TitleKind, id: number): Promise<string[]>;
};

export type TitleMatch = {
	tmdbId: number;
	creativeWorkType: TitleKind;
	title: string;
	posterPath: string | null;
	year: number | null;
	/** Same title, and a release in (or close to) that year. Anything else is a best guess. */
	exact: boolean;
};

/** Years a Letterboxd year may be off from TMDB's and still be the same film. */
const YEAR_SLACK = 3;
/** Results whose alternative titles are checked when no title matches. */
const ALTERNATIVE_CANDIDATES = 2;

export function normalizeTitle(value: string) {
	return value
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLocaleLowerCase('en-US')
		.replace(/&/g, 'and')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim();
}

function yearOf(result: TitleResult) {
	const year = result.date ? Number(result.date.slice(0, 4)) : NaN;
	return Number.isInteger(year) && year > 0 ? year : null;
}

function sameTitle(result: TitleResult, wanted: string) {
	return (
		normalizeTitle(result.title) === wanted ||
		(!!result.originalTitle && normalizeTitle(result.originalTitle) === wanted)
	);
}

/** How many years off a result is; Infinity when either year is unknown. */
function distance(result: TitleResult, year: number | null) {
	const resultYear = yearOf(result);
	return year === null || resultYear === null ? Infinity : Math.abs(resultYear - year);
}

/** The result closest to `year`, first among equals. */
function closest(results: TitleResult[], year: number | null) {
	let best: TitleResult | undefined;
	for (const result of results) {
		if (!best || distance(result, year) < distance(best, year)) best = result;
	}
	return best;
}

/** The part before the first comma or colon, when there is one. */
export function shortTitle(title: string) {
	const short = title.split(/[,:]/)[0].trim();
	return short.length >= 3 && short !== title.trim() ? short : null;
}

function toMatch(kind: TitleKind, result: TitleResult, exact: boolean): TitleMatch {
	return {
		tmdbId: result.id,
		creativeWorkType: kind,
		title: result.title,
		posterPath: result.posterPath ?? null,
		year: yearOf(result),
		exact
	};
}

/**
 * The same title (or original title) within a few years: the closest one,
 * a guess when more than a year off. Without a year, the first.
 */
function byTitle(results: TitleResult[], wanted: string, year: number | null) {
	const same = results.filter((result) => sameTitle(result, wanted));
	if (year === null) return same[0] ? { result: same[0], exact: true } : null;
	const result = closest(same, year);
	if (!result || distance(result, year) > YEAR_SLACK) return null;
	return { result, exact: distance(result, year) <= 1 };
}

async function findKind(
	api: TitleSearch,
	kind: TitleKind,
	title: string,
	year: number | null
): Promise<{ match: TitleMatch | null; guess?: TitleResult }> {
	const wanted = normalizeTitle(title);

	// A release that year (for movies TMDB counts festival and later releases
	// too, which is often the year Letterboxd has): the one first released
	// closest to it.
	const inYear = year ? await api.search(kind, title, year) : [];
	const sameInYear = inYear.filter((result) => sameTitle(result, wanted));
	if (sameInYear.length > 0) {
		const best = closest(sameInYear, year)!;
		if (distance(best, year) <= 1) return { match: toMatch(kind, best, true) };
		// First released in another year: one with the same title first released
		// then (a remake missing from this year's results) wins.
		const closer = byTitle(await api.search(kind, title), wanted, year);
		return { match: toMatch(kind, closer?.exact ? closer.result : best, true) };
	}

	const any = await api.search(kind, title);
	const found = byTitle(any, wanted, year);
	if (found) return { match: toMatch(kind, found.result, found.exact) };

	// Known under another title here (Nausicaä → Warriors of the Wind).
	if (kind === 'movie') {
		const candidates = [...inYear, ...any]
			.filter((result, index, all) => all.findIndex((other) => other.id === result.id) === index)
			.filter((result) => year === null || distance(result, year) <= YEAR_SLACK)
			.slice(0, ALTERNATIVE_CANDIDATES);
		for (const result of candidates) {
			const titles = await api.alternativeTitles(kind, result.id);
			if (titles.some((alternative) => normalizeTitle(alternative) === wanted)) {
				return { match: toMatch(kind, result, distance(result, year) <= 1 || year === null) };
			}
		}
	}

	// TMDB finds nothing for some long titles; the part before the first comma
	// or colon may find it, but only with the full title.
	const short = inYear.length === 0 && any.length === 0 ? shortTitle(title) : null;
	if (short) {
		const results = await api.search(kind, short);
		const full = byTitle(results, wanted, year);
		if (full) return { match: toMatch(kind, full.result, full.exact) };
	}

	const guess = year
		? inYear.find((result) => yearOf(result) === year)
		: kind === 'movie'
			? any[0]
			: undefined;
	return { match: null, guess };
}

/**
 * Finds the TMDB movie for a Letterboxd title and year; when no movie has the
 * same title, a TV show with it; else the top movie of that year as a best
 * guess. Null when nothing fits.
 */
export async function findTitle(
	api: TitleSearch,
	title: string,
	year: number | null
): Promise<TitleMatch | null> {
	const query = title.trim();
	if (!query) return null;
	const movie = await findKind(api, 'movie', query, year);
	if (movie.match) return movie.match;
	const tv = await findKind(api, 'tv_show', query, year);
	if (tv.match) return tv.match;
	return movie.guess ? toMatch('movie', movie.guess, false) : null;
}
