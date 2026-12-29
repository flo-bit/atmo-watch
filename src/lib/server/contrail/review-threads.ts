import { getDialect, recordsTableName, visibleRecordSql, type Database } from '@atmo-dev/contrail';

const table = recordsTableName('comment');
const pageSize = 25;
const replySize = 250;
type Row = { uri: string; cid: string; did: string; record: string };

function directWhere(db: Database) {
	return `${getDialect(db).jsonExtract('c.record', 'subjectUri')} = ? AND ${visibleRecordSql('c')}`;
}

/** Page by the same date the thread displays, not the order of ingestion. */
export async function directComments(
	db: Database,
	review: string,
	page: number
): Promise<{ results: Row[]; page: number; pages: number; total: number }> {
	const created = getDialect(db).jsonExtract('c.record', 'createdAt');
	const query = db.prepare(
		`SELECT c.uri, c.cid, c.did, c.record, COUNT(*) OVER () AS total
		   FROM ${table} c WHERE ${directWhere(db)}
		  ORDER BY julianday(${created}) DESC, c.time_us DESC, c.uri
		  LIMIT ? OFFSET ?`
	);
	const offset = (page - 1) * pageSize;
	const { results } = await query.bind(review, pageSize, offset).all<Row & { total: number }>();
	// The last thread on this page may have been removed since navigation.
	if (!results.length && page > 1) return directComments(db, review, 1);
	const total = results[0]?.total ?? 0;
	return { results, page, pages: Math.max(1, Math.ceil(total / pageSize)), total };
}

/**
 * Follow native threads by rootUri (including replies to a legacy comment), and
 * review-rooted replies by subjectUri. UNION visits each URI once. Visible
 * review-rooted orphans start on page one. Use the same reachability rules for
 * the total, so a disconnected reply cannot inflate a multi-page count.
 * A visible parent behind a hidden native root is unreachable, not missing:
 * its review-rooted descendants are excluded too. Paging bounds the returned
 * payload, not traversal: each page walks all matching keys for exact counts.
 * CROSS JOIN keeps the small URI set outermost. +t.uri strips TEXT affinity
 * to match the JSON expression indexes even when seeded from a TEXT column.
 * +root keeps SQLite on the subject index rather than scanning the review per child.
 */
function threads(db: Database, roots: string) {
	const field = (path: string) => getDialect(db).jsonExtract('c.record', path);
	const root = field('rootUri');
	const parent = field('subjectUri');
	return `WITH RECURSIVE thread(uri) AS (
		   ${roots}
		   UNION
		   SELECT c.uri FROM ${table} c
		    WHERE ? AND ${root} = ? AND ${parent} <> ? AND ${visibleRecordSql('c')}
		      AND NOT EXISTS (SELECT 1 FROM ${table} p WHERE p.uri = ${parent} AND ${visibleRecordSql('p')})
		   UNION
		   SELECT c.uri FROM thread t CROSS JOIN ${table} c ON ${root} = +t.uri
		    WHERE ${parent} <> ? AND ${visibleRecordSql('c')}
		   UNION
		   SELECT c.uri FROM thread t CROSS JOIN ${table} c ON ${parent} = +t.uri
		    WHERE +${root} = ? AND ${visibleRecordSql('c')}
		 )`;
}

export async function threadReplies(
	db: Database,
	review: string,
	roots: string[],
	first: boolean,
	page: number
): Promise<{ rows: Row[]; more: boolean; page: number }> {
	const { results } = await db
		.prepare(
			`${threads(db, 'SELECT value FROM json_each(?)')}
		 SELECT c.uri, c.cid, c.did, c.record FROM thread t CROSS JOIN ${table} c ON c.uri = t.uri
		  WHERE c.uri NOT IN (SELECT value FROM json_each(?))
		  ORDER BY c.time_us, c.uri LIMIT ? OFFSET ?`
		)
		.bind(
			JSON.stringify(roots),
			Number(first),
			review,
			review,
			review,
			review,
			JSON.stringify(roots),
			replySize + 1,
			(page - 1) * replySize
		)
		.all<Row>();
	if (!results.length && page > 1) return threadReplies(db, review, roots, first, 1);
	return { rows: results.slice(0, replySize), more: results.length > replySize, page };
}

export async function commentTotal(db: Database, review: string) {
	const result = await db
		.prepare(
			`${threads(db, `SELECT c.uri FROM ${table} c WHERE ${directWhere(db)}`)}
		 SELECT COUNT(*) AS total FROM thread`
		)
		.bind(review, 1, review, review, review, review)
		.first<{ total: number }>();
	return result!.total;
}
