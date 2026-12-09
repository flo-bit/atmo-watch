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
	/**
	 * `year` filters by the first release (or first air date); with `anyRelease`,
	 * movies released in any way that year (festival, premiere…). Dates in the
	 * results may be one country's release, not the first.
	 */
	search(
		kind: TitleKind,
		query: string,
		year?: number,
		anyRelease?: boolean
	): Promise<TitleResult[]>;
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
	/**
	 * What an earlier import could have picked for this title (`tv_show:<id>`
	 * for shows): every result with the same title, and the top result of each
	 * search (a best guess, or the first one offered when picking by hand). A
	 * re-run looks for its earlier records among these.
	 */
	seen?: string[];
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

function sameShowTitle(match: TitleMatch, query: string) {
	return normalizeTitle(match.title) === normalizeTitle(query);
}

function noteSeen(seen: Set<string>, kind: TitleKind, results: TitleResult[], wanted: string) {
	results.forEach((result, index) => {
		if (index === 0 || sameTitle(result, wanted)) {
			seen.add(kind === 'tv_show' ? `tv_show:${result.id}` : String(result.id));
		}
	});
}

async function findKind(
	api: TitleSearch,
	kind: TitleKind,
	title: string,
	year: number | null,
	seen: Set<string>
): Promise<{ match: TitleMatch | null; guess?: TitleResult; released?: TitleResult }> {
	const wanted = normalizeTitle(title);
	const same = (results: TitleResult[]) => results.find((result) => sameTitle(result, wanted));
	const search = async (query: string, inYear?: number, anyRelease?: boolean) => {
		const results = await api.search(kind, query, inYear, anyRelease);
		noteSeen(seen, kind, results, wanted);
		return results;
	};

	// First released that year: TMDB's most relevant one with the title.
	const inYear = year ? await search(title, year) : [];
	const first = same(inYear);
	if (first) return { match: toMatch(kind, first, true) };

	// Released some other way that year (Letterboxd often has the festival
	// year). Further off than a few years it may be a re-release of an older
	// film (Watchmen 2019 is the show), so a show with the title comes first.
	let released: TitleResult | undefined;
	if (year && kind === 'movie') {
		released = same(await search(title, year, true));
		if (released && distance(released, year) <= YEAR_SLACK) {
			return { match: toMatch(kind, released, true) };
		}
	}

	const any = await search(title);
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
				return { match: toMatch(kind, result, year === null || distance(result, year) <= 1) };
			}
		}
	}

	// TMDB finds nothing for some long titles; the part before the first comma
	// or colon may find it, but only with the full title.
	const short = inYear.length === 0 && any.length === 0 ? shortTitle(title) : null;
	if (short) {
		const results = await search(short);
		const full = byTitle(results, wanted, year);
		if (full) return { match: toMatch(kind, full.result, full.exact) };
	}

	const guess = year ? inYear[0] : kind === 'movie' ? any[0] : undefined;
	return { match: null, guess, released };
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
	const seen = new Set<string>();
	const withSeen = (match: TitleMatch) => ({ ...match, seen: [...seen] });
	const movie = await findKind(api, 'movie', query, year, seen);
	if (movie.match) {
		// What a title search without the year finds too: earlier imports picked from it.
		if (year) noteSeen(seen, 'movie', await api.search('movie', query), normalizeTitle(query));
		return withSeen(movie.match);
	}
	const tv = await findKind(api, 'tv_show', query, year, seen);
	// A show only known here by its original title loses to a film released that year.
	if (
		tv.match &&
		!(movie.released && tv.match.title !== query && !sameShowTitle(tv.match, query))
	) {
		return withSeen(tv.match);
	}
	if (movie.released) return withSeen(toMatch('movie', movie.released, true));
	if (tv.match) return withSeen(tv.match);
	return movie.guess ? withSeen(toMatch('movie', movie.guess, false)) : null;
}
