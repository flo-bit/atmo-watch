import { getDialect, recordsTableName, visibleRecordSql, type Database } from '@atmo-dev/contrail';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const WATCHED_LIST_TYPES = `('watched', 'watched_movies', 'watched_tv_shows')`;
const WATCHED_LIST_NAMES = `('Watched Movies', 'Watched Shows')`;

type DiaryRow = {
	uri: string;
	did: string;
	kind: 'review' | 'watched';
	record: string;
	watched_at: string;
	sort_day: number;
	earlier_log: number;
};

function invalid(message: string) {
	return Response.json({ error: 'InvalidRequest', message }, { status: 400 });
}

function encodeCursor(sortDay: number, uri: string) {
	return btoa(JSON.stringify([sortDay, uri]));
}

function decodeCursor(value: string): [number, string] | null {
	try {
		const parsed: unknown = JSON.parse(atob(value));
		if (
			Array.isArray(parsed) &&
			parsed.length === 2 &&
			typeof parsed[0] === 'number' &&
			Number.isFinite(parsed[0]) &&
			typeof parsed[1] === 'string'
		) {
			return [parsed[0], parsed[1]];
		}
	} catch {
		// fall through
	}
	return null;
}

/**
 * One person's diary, newest first. Every review record is a log; its
 * `createdAt` is the watched date. A "watched" list item is a log without a
 * rating, dated by `completedAt` (or `addedAt`), except when it duplicates a
 * review:
 * - an item with its own watch date (`completedAt` differs from `addedAt`) is
 *   hidden when a review of the same title exists on that UTC day;
 * - a plain "watched" marker (`completedAt` equals `addedAt`, or no
 *   `completedAt`) is hidden when any review of the title exists. Earlier
 *   versions added one with every rating.
 */
export async function diaryResponse(db: Database, params: URLSearchParams) {
	const actor = params.get('actor') ?? '';
	if (!/^did:[a-z]+:[a-zA-Z0-9._:%-]{1,2000}$/.test(actor)) return invalid('actor must be a DID');

	const rawLimit = params.get('limit');
	const limit = rawLimit === null ? DEFAULT_LIMIT : Number(rawLimit);
	if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
		return invalid(`limit must be an integer from 1 to ${MAX_LIMIT}`);
	}

	const rawCursor = params.get('cursor');
	const cursor = rawCursor ? decodeCursor(rawCursor) : null;
	if (rawCursor && !cursor) return invalid('Invalid cursor');

	const dialect = getDialect(db);
	const reviewCreatedAt = dialect.jsonExtract('r.record', 'createdAt');
	const reviewWorkType = dialect.jsonExtract('r.record', 'creativeWorkType');
	const reviewTmdbId = dialect.jsonExtract('r.record', 'identifiers.tmdbId');
	const itemCompletedAt = dialect.jsonExtract('i.record', 'completedAt');
	const itemAddedAt = dialect.jsonExtract('i.record', 'addedAt');
	const itemWatchedAt = `COALESCE(${itemCompletedAt}, ${itemAddedAt})`;
	const itemWorkType = dialect.jsonExtract('i.record', 'creativeWorkType');
	const itemTmdbId = dialect.jsonExtract('i.record', 'identifiers.tmdbId');
	const itemListUri = dialect.jsonExtract('i.record', 'listUri');
	const previousListUri = dialect.jsonExtract('p.record', 'listUri');
	const previousWorkType = dialect.jsonExtract('p.record', 'creativeWorkType');
	const previousTmdbId = dialect.jsonExtract('p.record', 'identifiers.tmdbId');
	const previousWatchedAt = `COALESCE(${dialect.jsonExtract('p.record', 'completedAt')}, ${dialect.jsonExtract('p.record', 'addedAt')})`;
	const listType = dialect.jsonExtract('l.record', 'listType');
	const listName = dialect.jsonExtract('l.record', 'name');

	const result = await db
		.prepare(
			`WITH entries AS (
			   SELECT r.uri,
			          r.did,
			          'review' AS kind,
			          r.record,
			          strftime('%Y-%m-%dT%H:%M:%fZ', ${reviewCreatedAt}) AS watched_at,
			          julianday(${reviewCreatedAt}) AS sort_day,
			          0 AS earlier_log
			     FROM ${recordsTableName('review')} r
			    WHERE r.did = ?
			      AND r.cid IS NOT NULL
			      AND r.record IS NOT NULL AND ${visibleRecordSql('r')}
			      AND julianday(${reviewCreatedAt}) IS NOT NULL
			   UNION ALL
			   SELECT i.uri,
			          i.did,
			          'watched' AS kind,
			          i.record,
			          strftime('%Y-%m-%dT%H:%M:%fZ', ${itemWatchedAt}) AS watched_at,
			          julianday(${itemWatchedAt}) AS sort_day,
			          EXISTS (
			            SELECT 1
			              FROM ${recordsTableName('review')} r
			             WHERE r.did = i.did
			               AND r.cid IS NOT NULL
			               AND r.record IS NOT NULL AND ${visibleRecordSql('r')}
			               AND ${reviewWorkType} = ${itemWorkType}
			               AND ${reviewTmdbId} = ${itemTmdbId}
			               AND date(${reviewCreatedAt}) < date(${itemWatchedAt})
			          ) OR EXISTS (
			            SELECT 1
			              FROM ${recordsTableName('listItem')} p
			             WHERE p.did = i.did
			               AND p.cid IS NOT NULL
			               AND p.record IS NOT NULL AND ${visibleRecordSql('p')}
			               AND ${previousListUri} = ${itemListUri}
			               AND ${previousWorkType} = ${itemWorkType}
			               AND ${previousTmdbId} = ${itemTmdbId}
			               AND date(${previousWatchedAt}) < date(${itemWatchedAt})
			          ) AS earlier_log
			     FROM ${recordsTableName('listItem')} i
			     JOIN ${recordsTableName('list')} l
			       ON l.uri = ${itemListUri}
			      AND l.did = i.did
			      AND l.record IS NOT NULL AND ${visibleRecordSql('l')}
			    WHERE i.did = ?
			      AND i.cid IS NOT NULL
			      AND i.record IS NOT NULL AND ${visibleRecordSql('i')}
			      AND julianday(${itemWatchedAt}) IS NOT NULL
			      AND (${listType} IN ${WATCHED_LIST_TYPES} OR TRIM(${listName}) IN ${WATCHED_LIST_NAMES})
			      AND NOT EXISTS (
			        SELECT 1
			          FROM ${recordsTableName('review')} r
			         WHERE r.did = i.did
			           AND r.cid IS NOT NULL
			           AND r.record IS NOT NULL AND ${visibleRecordSql('r')}
			           AND ${reviewWorkType} = ${itemWorkType}
			           AND ${reviewTmdbId} = ${itemTmdbId}
			           AND (
			             julianday(${itemCompletedAt}) IS NOT julianday(${itemAddedAt})
			               AND date(${reviewCreatedAt}) = date(${itemWatchedAt})
			             OR julianday(${itemCompletedAt}) IS julianday(${itemAddedAt})
			               OR ${itemCompletedAt} IS NULL
			           )
			      )
			 )
			 SELECT uri, did, kind, record, watched_at, sort_day, earlier_log
			   FROM entries
			  ${cursor ? 'WHERE sort_day < ? OR (sort_day = ? AND uri < ?)' : ''}
			  ORDER BY sort_day DESC, uri DESC
			  LIMIT ?`
		)
		.bind(actor, actor, ...(cursor ? [cursor[0], cursor[0], cursor[1]] : []), limit + 1)
		.all<DiaryRow>();

	const rows = result.results.slice(0, limit);
	const entries = rows.flatMap((row) => {
		try {
			const value = JSON.parse(row.record);
			return [
				{
					uri: row.uri,
					did: row.did,
					kind: row.kind,
					watchedAt: row.watched_at,
					...(row.kind === 'review'
						? { review: value }
						: { listItem: value, rewatch: Boolean(row.earlier_log) })
				}
			];
		} catch {
			return [];
		}
	});
	const last = rows.at(-1);

	return Response.json(
		{
			entries,
			...(result.results.length > limit && last
				? { cursor: encodeCursor(last.sort_day, last.uri) }
				: {})
		},
		{ headers: { 'Cache-Control': 'no-store' } }
	);
}
