import { getDialect, recordsTableName, visibleRecordSql, type Database } from '@atmo-dev/contrail';

const table = recordsTableName('comment');
const pageSize = 25;
type Row = { uri: string; did: string; record: string };

/** Page by the same date the thread displays, not the order of ingestion. */
export async function directComments(
	db: Database,
	review: string,
	page: number
): Promise<{ results: Row[]; page: number; pages: number }> {
	const field = (path: string) => getDialect(db).jsonExtract('c.record', path);
	const query = db.prepare(
		`SELECT c.uri, c.did, c.record, COUNT(*) OVER () AS total
		   FROM ${table} c
		  WHERE ${field('subjectUri')} = ? AND ${visibleRecordSql('c')}
		  ORDER BY julianday(${field('createdAt')}) DESC, c.time_us DESC, c.uri
		  LIMIT ? OFFSET ?`
	);
	const offset = (page - 1) * pageSize;
	const { results } = await query.bind(review, pageSize, offset).all<Row & { total: number }>();
	// The last thread on this page may have been removed since navigation.
	if (!results.length && page > 1) return directComments(db, review, 1);
	const pages = Math.max(1, Math.ceil((results[0]?.total ?? 0) / pageSize));
	return { results, page, pages };
}

/**
 * A reply names either a direct comment or the review as its root. Start
 * with this page's direct URIs and their whole native threads, then follow
 * review-rooted children by subjectUri, even under a native reply. UNION
 * visits each URI once. Keep visible orphans on page one, not on every page.
 */
export async function threadReplies(db: Database, review: string, roots: string[], first: boolean) {
	const field = (path: string) => getDialect(db).jsonExtract('c.record', path);
	const root = field('rootUri');
	const parent = field('subjectUri');
	const { results } = await db
		.prepare(
			`WITH RECURSIVE page(uri) AS (SELECT value FROM json_each(?)),
		 thread(uri) AS (
		   SELECT uri FROM page
		   UNION
		   SELECT c.uri FROM ${table} c
		    WHERE ${root} IN (SELECT uri FROM page) AND ${parent} <> ? AND ${visibleRecordSql('c')}
		   UNION
		   SELECT c.uri FROM ${table} c
		    WHERE ? AND ${root} = ? AND ${parent} <> ? AND ${visibleRecordSql('c')}
		      AND NOT EXISTS (SELECT 1 FROM ${table} p WHERE p.uri = ${parent} AND ${visibleRecordSql('p')})
		   UNION
		   SELECT c.uri FROM thread t JOIN ${table} c ON ${parent} = t.uri
		    WHERE +${root} = ? AND ${visibleRecordSql('c')}
		 )
		 SELECT c.uri, c.did, c.record FROM thread t JOIN ${table} c ON c.uri = t.uri
		  WHERE c.uri NOT IN (SELECT uri FROM page)
		  ORDER BY c.time_us DESC, c.uri`
		)
		.bind(JSON.stringify(roots), review, Number(first), review, review, review)
		.all<Row>();
	return results;
}

/** Only needed for multi-page threads. Count each visible record once, without fetching off-page replies. */
export async function commentTotal(db: Database, review: string) {
	const parent = getDialect(db).jsonExtract('c.record', 'subjectUri');
	const root = getDialect(db).jsonExtract('c.record', 'rootUri');
	const result = await db
		.prepare(
			`WITH direct AS (SELECT c.uri FROM ${table} c WHERE ${parent} = ? AND ${visibleRecordSql('c')})
		 SELECT (SELECT COUNT(*) FROM direct) + COUNT(*) AS total
		   FROM ${table} c
		  WHERE ${root} IN (SELECT uri FROM direct UNION ALL SELECT ?)
		    AND ${parent} <> ? AND ${visibleRecordSql('c')}`
		)
		.bind(review, review, review)
		.first<{ total: number }>();
	return result!.total;
}
