import {
	getDialect,
	recordsTableName,
	resolveProfiles,
	type ContrailConfig,
	type Database
} from '@atmo-dev/contrail';
import { latestFirst } from './ratings';
import {
	WATCHED_LIST_NAMES,
	WATCHED_LIST_TYPES,
	WATCHLIST_LIST_TYPES,
	blobCid,
	mediaColumns,
	mediaConditions
} from './profile';

/**
 * Recent logs by a set of people (the accounts someone follows). The DID list
 * is bound as one JSON array, so it stays under D1's bound-parameter limit and
 * still filters through Contrail's `did` index.
 */

export const MAX_ACTORS = 2_500;
const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 12;
const DID_PATTERN = /^did:[a-z]+:[a-zA-Z0-9._:%-]{1,2048}$/;
/** Lists of liked films (popfeed likes can't point at a film). */
export const LIKED_LIST_TYPES = ['liked'];
/** Actions of one person on one title this close together count as one. */
const SAME_MOMENT_DAYS = 1;

export type ActivityKind = 'review' | 'watched' | 'liked' | 'watchlist';

type ActivityRow = {
	uri: string;
	did: string;
	kind: ActivityKind;
	creative_work_type: 'movie' | 'tv_show';
	tmdb_id: number;
	title: string | null;
	poster_url: string | null;
	poster_blob: string | null;
	watched_at: string;
	rating: number | null;
	is_revisit: number;
	has_text: number;
};

function invalid(message: string) {
	return Response.json({ error: 'InvalidRequest', message }, { status: 400 });
}

/** `actors` may repeat or be comma-separated; invalid or duplicate DIDs are rejected/dropped. */
export function readActors(params: URLSearchParams) {
	const actors = new Set<string>();
	for (const value of params.getAll('actors')) {
		for (const actor of value.split(',')) {
			const did = actor.trim();
			if (!did) continue;
			if (!DID_PATTERN.test(did)) return undefined;
			actors.add(did);
		}
	}
	return [...actors];
}

/** Whether text is non-empty after trimming whitespace, as `listWrittenRecords` defines it. */
function hasTextSql(text: string) {
	const whitespace =
		'CHAR(9, 10, 11, 12, 13, 32, 133, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279)';
	return `TRIM(COALESCE(${text}, ''), ${whitespace}) <> ''`;
}

/**
 * `watch.atmo.review.listActivity`: the newest actions of the given people,
 * one entry per person and title, newest first. Actions are reviews (with or
 * without stars or text), items of their watched lists (`watched`), liked
 * lists (`liked`) and watchlists (`watchlist`). Plain "watched" markers of
 * reviewed titles are skipped, as in the diary and profile. Of one person's
 * actions on a title, the latest wins; actions within a day of it count as
 * the same moment, and then review > watched > liked > watchlist.
 */
export async function activityResponse(
	db: Database,
	params: URLSearchParams,
	config: ContrailConfig
) {
	const actors = readActors(params);
	if (!actors) return invalid('actors must be DIDs');
	if (actors.length > MAX_ACTORS) return invalid(`At most ${MAX_ACTORS} actors`);
	const rawLimit = params.get('limit');
	const limit = rawLimit === null ? DEFAULT_LIMIT : Number(rawLimit);
	if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
		return invalid(`limit must be an integer from 1 to ${MAX_LIMIT}`);
	}
	if (actors.length === 0) return Response.json({ items: [], profiles: [] });

	const items = await queryActivity(db, actors, limit);
	const profiles = await resolveProfiles(db, config, [...new Set(items.map((item) => item.did))]);
	return Response.json({ items, profiles: Object.values(profiles).flat() });
}

/** The activity rows behind `listActivity`, without profiles. */
export async function queryActivity(db: Database, actors: string[], limit: number) {
	const dialect = getDialect(db);
	const field = (alias: string, path: string) => dialect.jsonExtract(`${alias}.record`, path);
	const rating = field('r', 'rating');
	const createdAt = field('r', 'createdAt');
	const completedAt = field('li', 'completedAt');
	const addedAt = field('li', 'addedAt');
	const listType = field('l', 'listType');
	const listName = field('l', 'name');
	const placeholders = (values: unknown[]) => values.map(() => '?').join(', ');
	const actorsJson = JSON.stringify(actors);

	const result = await db
		.prepare(
			`WITH actors AS (SELECT value AS did FROM json_each(?)),
			 events AS (
			   SELECT r.uri, r.did, r.time_us, 'review' AS kind, ${mediaColumns(db, 'r')},
			          ${createdAt} AS watched_at,
			          CASE WHEN TYPEOF(${rating}) = 'integer' AND ${rating} BETWEEN 1 AND 10
			               THEN ${rating} END AS rating,
			          CASE WHEN ${field('r', 'isRevisit')} = 1 THEN 1 ELSE 0 END AS is_revisit,
			          CASE WHEN ${hasTextSql(field('r', 'text'))} THEN 1 ELSE 0 END AS has_text
			     FROM ${recordsTableName('review')} r
			    WHERE r.did IN (SELECT did FROM actors) AND ${mediaConditions(db, 'r')}
			   UNION ALL
			   SELECT li.uri, li.did, li.time_us,
			          CASE WHEN ${listType} IN (${placeholders(LIKED_LIST_TYPES)}) THEN 'liked'
			               WHEN ${listType} IN (${placeholders(WATCHLIST_LIST_TYPES)}) THEN 'watchlist'
			               ELSE 'watched' END AS kind,
			          ${mediaColumns(db, 'li')},
			          CASE WHEN ${listType} IN (${placeholders(LIKED_LIST_TYPES)})
			                 OR ${listType} IN (${placeholders(WATCHLIST_LIST_TYPES)})
			               THEN ${addedAt}
			               ELSE COALESCE(${completedAt}, ${addedAt}) END AS watched_at,
			          NULL AS rating, 0 AS is_revisit, 0 AS has_text
			     FROM ${recordsTableName('listItem')} li
			     JOIN ${recordsTableName('list')} l
			       ON l.uri = ${field('li', 'listUri')} AND l.did = li.did AND l.record IS NOT NULL
			    WHERE li.did IN (SELECT did FROM actors) AND ${mediaConditions(db, 'li')}
			      AND (${listType} IN (${placeholders(LIKED_LIST_TYPES)})
			           OR ${listType} IN (${placeholders(WATCHLIST_LIST_TYPES)})
			           OR (${listType} IN (${placeholders(WATCHED_LIST_TYPES)})
			               OR (${listType} IS NULL AND ${listName} IN (${placeholders(WATCHED_LIST_NAMES)})))
			              AND NOT (
			                (${completedAt} IS NULL OR julianday(${completedAt}) IS julianday(${addedAt}))
			                AND EXISTS (
			                  SELECT 1 FROM ${recordsTableName('review')} r2
			                   WHERE r2.did = li.did AND ${mediaConditions(db, 'r2')}
			                     AND ${field('r2', 'creativeWorkType')} = ${field('li', 'creativeWorkType')}
			                     AND ${field('r2', 'identifiers.tmdbId')} = ${field('li', 'identifiers.tmdbId')}
			                )
			              ))
			 ),
			 dated AS (
			   SELECT e.*, julianday(e.watched_at) AS day,
			          CASE kind WHEN 'review' THEN 0 WHEN 'watched' THEN 1 WHEN 'liked' THEN 2 ELSE 3 END
			            AS priority
			     FROM events e
			    WHERE julianday(watched_at) IS NOT NULL
			      -- A date in the future is a mistake, not the newest action.
			      AND julianday(watched_at) <= julianday('now', '+1 day')
			 ),
			 latest AS (
			   SELECT d.*, MAX(day) OVER (PARTITION BY did, creative_work_type, tmdb_id) AS last_day
			     FROM dated d
			 ),
			 ranked AS (
			   SELECT e.*, ROW_NUMBER() OVER (
			            PARTITION BY did, creative_work_type, tmdb_id
			            ORDER BY e.day >= e.last_day - ${SAME_MOMENT_DAYS} DESC, e.priority,
			                     ${latestFirst('e.watched_at', 'e')}
			          ) AS film_rank
			     FROM latest e
			 )
			 SELECT uri, did, kind, creative_work_type, tmdb_id, title, poster_url, poster_blob,
			        strftime('%Y-%m-%dT%H:%M:%fZ', watched_at) AS watched_at,
			        rating, is_revisit, has_text
			   FROM ranked
			  WHERE film_rank = 1
			  ORDER BY julianday(watched_at) DESC, time_us DESC, uri DESC
			  LIMIT ?`
		)
		.bind(
			actorsJson,
			...LIKED_LIST_TYPES,
			...WATCHLIST_LIST_TYPES,
			...LIKED_LIST_TYPES,
			...WATCHLIST_LIST_TYPES,
			...LIKED_LIST_TYPES,
			...WATCHLIST_LIST_TYPES,
			...WATCHED_LIST_TYPES,
			...WATCHED_LIST_NAMES,
			limit
		)
		.all<ActivityRow>();

	return result.results.map((row) => {
		const posterCid = blobCid(row.poster_blob);
		return {
			uri: row.uri,
			did: row.did,
			kind: row.kind,
			creativeWorkType: row.creative_work_type,
			tmdbId: row.tmdb_id,
			title: row.title ?? '',
			...(row.poster_url ? { posterUrl: row.poster_url } : {}),
			...(posterCid ? { posterCid } : {}),
			watchedAt: row.watched_at,
			...(row.rating !== null ? { rating: row.rating } : {}),
			isRevisit: row.is_revisit === 1,
			hasText: row.has_text === 1
		};
	});
}

/**
 * `watch.atmo.review.listWrittenByActors`: written reviews (non-empty text) of
 * the given people, through Contrail's normal record pipeline (newest first,
 * profiles, likes).
 */
export async function writtenByActorsSource(db: Database, params: URLSearchParams) {
	const actors = readActors(params);
	if (!actors || actors.length > MAX_ACTORS) throw new Error('Invalid actors');
	const text = getDialect(db).jsonExtract('r.record', 'text');
	return {
		conditions: [`r.did IN (SELECT value FROM json_each(?))`, hasTextSql(text)],
		params: [JSON.stringify(actors)]
	};
}
