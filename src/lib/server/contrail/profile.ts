import { getDialect, recordsTableName, visibleRecordSql, type Database } from '@atmo-dev/contrail';

/**
 * Profile queries over one person's records. Everything is filtered by `did`
 * first (Contrail's `did` index), so cost scales with that person's history,
 * and results are paged so a large import never loads at once.
 */

import { PROFILE_FILM_SORTS, type ProfileFilmSort } from '../../profile';
import { LIKED_LIST_TYPE } from '../../liked';

const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 60;
const MAX_OFFSET = 100_000;
export const WATCHED_LIST_TYPES = ['watched', 'watched_movies', 'watched_tv_shows'];
export const WATCHED_LIST_NAMES = ['Watched Movies', 'Watched Shows'];
export const WATCHLIST_LIST_TYPES = ['watchlist', 'movie_watchlist', 'tv_show_watchlist'];

type FilmRow = {
	creative_work_type: 'movie' | 'tv_show';
	tmdb_id: number;
	title: string;
	poster_url: string | null;
	poster_blob: string | null;
	release_date: string | null;
	watched_at: string;
	rating: number | null;
	total: number;
};

type WatchlistRow = Omit<FilmRow, 'watched_at' | 'rating'> & { added_at: string };

function invalid(message: string) {
	return Response.json({ error: 'InvalidRequest', message }, { status: 400 });
}

function readActor(params: URLSearchParams) {
	const actor = params.get('actor') ?? '';
	return /^did:[a-z]+:[a-zA-Z0-9._:%-]{1,2048}$/.test(actor) ? actor : undefined;
}

function readPage(params: URLSearchParams) {
	const rawLimit = params.get('limit');
	const rawCursor = params.get('cursor');
	const limit = rawLimit === null ? DEFAULT_LIMIT : Number(rawLimit);
	const offset = rawCursor === null || rawCursor === '' ? 0 : Number(rawCursor);
	if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return undefined;
	if (!Number.isInteger(offset) || offset < 0 || offset > MAX_OFFSET) return undefined;
	return { limit, offset };
}

function placeholders(values: unknown[]) {
	return values.map(() => '?').join(', ');
}

/**
 * Shared column checks: a live record with a supported type and a positive
 * integer TMDB ID. The unary `+` keeps SQLite from reading through Contrail's
 * everyone-wide `creativeWorkType` index instead of the per-person ones.
 */
export function mediaConditions(db: Database, alias: string) {
	const dialect = getDialect(db);
	const type = dialect.jsonExtract(`${alias}.record`, 'creativeWorkType');
	const tmdbId = dialect.jsonExtract(`${alias}.record`, 'identifiers.tmdbId');
	// No \`record IS NOT NULL\`: the type check already excludes deleted
	// records, and leaving \`record\` out lets SQLite answer from an index.
	return `${alias}.cid IS NOT NULL
		AND ${visibleRecordSql(alias)}
		AND +${type} IN ('movie', 'tv_show')
		AND TYPEOF(${tmdbId}) IN ('text', 'integer')
		AND CAST(${tmdbId} AS TEXT) <> ''
		AND CAST(${tmdbId} AS TEXT) NOT GLOB '*[^0-9]*'
		AND CAST(${tmdbId} AS INTEGER) BETWEEN 1 AND 2147483647`;
}

function displayColumns(db: Database, alias: string) {
	const dialect = getDialect(db);
	const field = (path: string) => dialect.jsonExtract(`${alias}.record`, path);
	return `${field('title')} AS title,
		${field('posterUrl')} AS poster_url,
		${field('poster')} AS poster_blob`;
}

/** Identity and sort columns only; `mediaColumns` adds the display fields. */
function mediaKeyColumns(db: Database, alias: string) {
	const dialect = getDialect(db);
	const field = (path: string) => dialect.jsonExtract(`${alias}.record`, path);
	return `${field('creativeWorkType')} AS creative_work_type,
		CAST(${field('identifiers.tmdbId')} AS INTEGER) AS tmdb_id,
		${field('releaseDate')} AS release_date`;
}

export function mediaColumns(db: Database, alias: string) {
	const dialect = getDialect(db);
	const field = (path: string) => dialect.jsonExtract(`${alias}.record`, path);
	return `${field('creativeWorkType')} AS creative_work_type,
		CAST(${field('identifiers.tmdbId')} AS INTEGER) AS tmdb_id,
		${field('title')} AS title,
		${field('posterUrl')} AS poster_url,
		${field('poster')} AS poster_blob,
		${field('releaseDate')} AS release_date`;
}

/** Lists of one person that match the given types or names. */
function listUris(db: Database, types: string[], names: string[]) {
	const dialect = getDialect(db);
	const listType = dialect.jsonExtract('l.record', 'listType');
	const name = dialect.jsonExtract('l.record', 'name');
	const nameCondition = names.length
		? ` OR (${listType} IS NULL AND ${name} IN (${placeholders(names)}))`
		: '';
	return {
		sql: `SELECT l.uri FROM ${recordsTableName('list')} l
			WHERE l.did = ? AND l.record IS NOT NULL AND ${visibleRecordSql('l')}
			  AND (${listType} IN (${placeholders(types)})${nameCondition})`,
		bindings: (did: string) => [did, ...types, ...names]
	};
}

/**
 * Every watch of one person, one row per film: review records plus items in
 * their watched lists. The film's rating is the one on its latest review with
 * a rating (rating 0 marks a written review without one).
 */
function filmsCte(db: Database) {
	const dialect = getDialect(db);
	const rating = dialect.jsonExtract('r.record', 'rating');
	const createdAt = dialect.jsonExtract('r.record', 'createdAt');
	const listUri = dialect.jsonExtract('li.record', 'listUri');
	const completedAt = dialect.jsonExtract('li.record', 'completedAt');
	const addedAt = dialect.jsonExtract('li.record', 'addedAt');
	const watched = listUris(db, WATCHED_LIST_TYPES, WATCHED_LIST_NAMES);
	const reviewField = (alias: string, path: string) => dialect.jsonExtract(`${alias}.record`, path);
	const itemField = (path: string) => dialect.jsonExtract('li.record', path);

	return {
		sql: `WITH watched_lists AS (${watched.sql}),
		events AS (
		  SELECT r.uri, r.time_us, ${mediaKeyColumns(db, 'r')},
		         ${createdAt} AS watched_at,
		         CASE WHEN TYPEOF(${rating}) = 'integer' AND ${rating} BETWEEN 1 AND 10
		              THEN ${rating} END AS rating
		    FROM ${recordsTableName('review')} r
		   WHERE r.did = ? AND ${mediaConditions(db, 'r')}
		  UNION ALL
		  SELECT li.uri, li.time_us, ${mediaKeyColumns(db, 'li')},
		         COALESCE(${completedAt}, ${addedAt}) AS watched_at,
		         NULL AS rating
		    FROM ${recordsTableName('listItem')} li
		   WHERE li.did = ? AND ${mediaConditions(db, 'li')}
		     AND ${listUri} IN (SELECT uri FROM watched_lists)
		     -- A plain "watched" marker (no own watch date) is not a watch of its
		     -- own when the title has a review; the diary hides it the same way.
		     AND NOT (
		       (${completedAt} IS NULL OR julianday(${completedAt}) IS julianday(${addedAt}))
		       AND EXISTS (
		         SELECT 1 FROM ${recordsTableName('review')} r2
		          WHERE r2.did = li.did AND ${mediaConditions(db, 'r2')}
		            AND ${reviewField('r2', 'creativeWorkType')} = ${itemField('creativeWorkType')}
		            AND ${reviewField('r2', 'identifiers.tmdbId')} = ${itemField('identifiers.tmdbId')}
		       )
		     )
		),
		-- One sortable key per watch, in \`latestFirst\` order (watched time, then
		-- index time, then record key). SQLite keeps julianday in whole
		-- milliseconds, so the integer form is exact. Materialized: read once,
		-- then grouped and joined back.
		dated AS MATERIALIZED (
		  SELECT e.*,
		         printf('%015d%020d', CAST(ROUND(COALESCE(julianday(e.watched_at), 0) * 86400000) AS INTEGER),
		                e.time_us) || e.uri AS log_key
		    FROM events e
		   WHERE watched_at IS NOT NULL
		),
		-- Per film: its latest watch, its latest rated watch, any release date.
		-- Grouping is much cheaper than window functions over wide rows.
		per_film AS (
		  SELECT creative_work_type, tmdb_id,
		         MAX(log_key) AS latest_key,
		         MAX(CASE WHEN rating IS NOT NULL THEN log_key || char(9) || rating END) AS rated_key,
		         MAX(release_date) AS release_date
		    FROM dated
		   GROUP BY creative_work_type, tmdb_id
		),
		films AS (
		  SELECT d.uri, f.creative_work_type, f.tmdb_id, f.release_date, d.watched_at,
		         CAST(SUBSTR(f.rated_key, INSTR(f.rated_key, char(9)) + 1) AS INTEGER) AS rating
		    FROM per_film f
		    JOIN dated d ON d.log_key = f.latest_key
		)`,
		bindings: (did: string) => [...watched.bindings(did), did, did]
	};
}

const FILM_ORDER: Record<ProfileFilmSort, string> = {
	date: 'watched_at DESC, creative_work_type ASC, tmdb_id ASC',
	rating: 'rating IS NULL, rating DESC, watched_at DESC, creative_work_type ASC, tmdb_id ASC',
	year: 'release_date IS NULL, release_date DESC, watched_at DESC, creative_work_type ASC, tmdb_id ASC'
};

/** The blob CID from a JSON-extracted `poster` blob (`ref.$link`, or a legacy `cid`). */
export function blobCid(value: string | null) {
	if (!value) return undefined;
	try {
		const blob = JSON.parse(value) as { ref?: { $link?: unknown }; cid?: unknown };
		const cid = blob.ref?.$link ?? blob.cid;
		return typeof cid === 'string' && /^[a-z0-9]{8,128}$/i.test(cid) ? cid : undefined;
	} catch {
		return undefined;
	}
}

function toMedia(row: Omit<FilmRow, 'watched_at' | 'rating' | 'total'>) {
	const posterCid = blobCid(row.poster_blob);
	return {
		creativeWorkType: row.creative_work_type,
		tmdbId: row.tmdb_id,
		title: row.title ?? '',
		...(row.poster_url ? { posterUrl: row.poster_url } : {}),
		...(posterCid ? { posterCid } : {}),
		...(row.release_date ? { releaseDate: row.release_date } : {})
	};
}

function nextCursor(offset: number, limit: number, total: number) {
	return offset + limit < total ? { cursor: String(offset + limit) } : {};
}

/** `watch.atmo.review.getProfileFilms`: one person's watched films, paged. */
export async function profileFilmsResponse(db: Database, params: URLSearchParams) {
	const actor = readActor(params);
	const page = readPage(params);
	const sort = (params.get('sort') ?? 'date') as ProfileFilmSort;
	if (!actor) return invalid('actor must be a DID');
	if (!page) return invalid('Invalid limit or cursor');
	if (!PROFILE_FILM_SORTS.includes(sort)) return invalid('Invalid sort');

	const films = filmsCte(db);
	const result = await db
		.prepare(
			// Sort and page the narrow rows; read titles and posters for the page only.
			`${films.sql},
			 page AS (
			   SELECT films.*, COUNT(*) OVER () AS total
			     FROM films
			    ORDER BY ${FILM_ORDER[sort]}
			    LIMIT ? OFFSET ?
			 )
			 SELECT page.*, ${displayColumns(db, 'src')}
			   FROM page
			   JOIN (SELECT p.uri,
			                COALESCE(
			                  (SELECT record FROM ${recordsTableName('review')} WHERE uri = p.uri),
			                  (SELECT record FROM ${recordsTableName('listItem')} WHERE uri = p.uri)
			                ) AS record
			           FROM page p) src
			     ON src.uri = page.uri
			  ORDER BY ${FILM_ORDER[sort]}`
		)
		.bind(...films.bindings(actor), page.limit, page.offset)
		.all<FilmRow>();

	const total = result.results[0]?.total ?? 0;
	return Response.json({
		items: result.results.map((row) => ({
			...toMedia(row),
			watchedAt: row.watched_at,
			...(row.rating !== null ? { rating: row.rating } : {})
		})),
		...nextCursor(page.offset, page.limit, total)
	});
}

/** `watch.atmo.review.getProfileStats`: distinct films watched in total and in one year. */
export async function profileStatsResponse(db: Database, params: URLSearchParams) {
	const actor = readActor(params);
	if (!actor) return invalid('actor must be a DID');
	const year = params.get('year') ?? String(new Date().getUTCFullYear());
	if (!/^\d{4}$/.test(year)) return invalid('Invalid year');

	const films = filmsCte(db);
	const row = await db
		.prepare(
			// One pass: a film counts once (as in \`films\`), in a year when any
			// watch of it falls in that year.
			`${films.sql}
			 SELECT COUNT(DISTINCT creative_work_type || ':' || tmdb_id) AS watched,
			        COUNT(DISTINCT CASE WHEN SUBSTR(watched_at, 1, 4) = ?
			                            THEN creative_work_type || ':' || tmdb_id END) AS watched_this_year
			   FROM dated`
		)
		.bind(...films.bindings(actor), year)
		.first<{ watched: number; watched_this_year: number }>();

	return Response.json({
		watched: row?.watched ?? 0,
		watchedThisYear: row?.watched_this_year ?? 0
	});
}

/** `watch.atmo.listItem.getProfileWatchlist`: one person's watchlist items, newest first, paged. */
export async function profileWatchlistResponse(db: Database, params: URLSearchParams) {
	const actor = readActor(params);
	const page = readPage(params);
	if (!actor) return invalid('actor must be a DID');
	if (!page) return invalid('Invalid limit or cursor');

	const dialect = getDialect(db);
	const listUri = dialect.jsonExtract('li.record', 'listUri');
	const addedAt = dialect.jsonExtract('li.record', 'addedAt');
	const watchlists = listUris(db, WATCHLIST_LIST_TYPES, []);
	const result = await db
		.prepare(
			`WITH watchlists AS (${watchlists.sql}),
			 items AS (
			   SELECT li.uri, ${mediaColumns(db, 'li')}, ${addedAt} AS added_at
			     FROM ${recordsTableName('listItem')} li
			    WHERE li.did = ? AND ${mediaConditions(db, 'li')}
			      AND ${listUri} IN (SELECT uri FROM watchlists)
			 ),
			 ranked AS (
			   SELECT items.*, ROW_NUMBER() OVER (
			            PARTITION BY creative_work_type, tmdb_id ORDER BY added_at DESC, uri ASC
			          ) AS film_rank
			     FROM items
			 )
			 SELECT ranked.*, COUNT(*) OVER () AS total
			   FROM ranked
			  WHERE film_rank = 1
			  ORDER BY added_at DESC, uri ASC
			  LIMIT ? OFFSET ?`
		)
		.bind(...watchlists.bindings(actor), actor, page.limit, page.offset)
		.all<WatchlistRow>();

	const total = result.results[0]?.total ?? 0;
	return Response.json({
		items: result.results.map((row) => ({ ...toMedia(row), addedAt: row.added_at ?? '' })),
		...nextCursor(page.offset, page.limit, total)
	});
}

/** `watch.atmo.listItem.getProfileLiked`: one person's liked titles, newest first, paged. */
export async function profileLikedResponse(db: Database, params: URLSearchParams) {
	const actor = readActor(params);
	const page = readPage(params);
	if (!actor) return invalid('actor must be a DID');
	if (!page) return invalid('Invalid limit or cursor');

	const dialect = getDialect(db);
	const listUri = dialect.jsonExtract('li.record', 'listUri');
	const addedAt = dialect.jsonExtract('li.record', 'addedAt');
	const lists = listUris(db, [LIKED_LIST_TYPE], []);
	const result = await db
		.prepare(
			`WITH lists AS (${lists.sql}),
			 items AS (
			   SELECT li.uri, ${mediaColumns(db, 'li')}, ${addedAt} AS added_at
			     FROM ${recordsTableName('listItem')} li
			    WHERE li.did = ? AND ${mediaConditions(db, 'li')}
			      AND ${listUri} IN (SELECT uri FROM lists)
			 ),
			 ranked AS (
			   SELECT items.*, ROW_NUMBER() OVER (
			            PARTITION BY creative_work_type, tmdb_id ORDER BY added_at DESC, uri ASC
			          ) AS film_rank
			     FROM items
			 )
			 SELECT ranked.*, COUNT(*) OVER () AS total
			   FROM ranked
			  WHERE film_rank = 1
			  ORDER BY added_at DESC, uri ASC
			  LIMIT ? OFFSET ?`
		)
		.bind(...lists.bindings(actor), actor, page.limit, page.offset)
		.all<WatchlistRow>();

	const total = result.results[0]?.total ?? 0;
	return Response.json({
		items: result.results.map((row) => ({ ...toMedia(row), addedAt: row.added_at ?? '' })),
		...nextCursor(page.offset, page.limit, total)
	});
}
