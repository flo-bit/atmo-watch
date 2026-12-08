import {
	getDialect,
	getMeta,
	recordsTableName,
	setMeta,
	type Database,
	type SchemaModule
} from '@atmo-dev/contrail';

/**
 * Indexes for Watch's per-person queries (diary, profile, friends' activity,
 * and Contrail's own `actor` listings). Contrail's `queryable` fields index one
 * JSON field each, across everyone; these lead with `did`, so one person's
 * history is read in order straight from the index, even after a large import.
 *
 * Applied right after `contrail.init` (see `runtime.ts`), the way Contrail
 * applies its own `SchemaModule`s. `CREATE INDEX IF NOT EXISTS` is idempotent;
 * the version key skips the statements once applied, so each isolate does one
 * read. Bump `INDEX_VERSION` when changing this list; `idx_watch_*` indexes
 * no longer in it are dropped. Keep DEVELOPMENT.md's production steps in sync.
 *
 * Query expressions must match these index expressions exactly
 * (`reviewWatchedDay`, `itemWatchedDay`), or SQLite cannot use them.
 */
export const INDEX_VERSION = '2';
const META_KEY = 'watch_indexes_version';
/** Live records only; every custom query filters on this. */
const LIVE = 'cid IS NOT NULL AND record IS NOT NULL';

/** `julianday` of a review's watched time (`createdAt`). */
export function reviewWatchedDay(db: Database, alias?: string) {
	const column = alias ? `${alias}.record` : 'record';
	return `julianday(${getDialect(db).jsonExtract(column, 'createdAt')})`;
}

/** A list item's watched time: `completedAt`, else `addedAt`. */
export function itemWatchedAt(db: Database, alias?: string) {
	const dialect = getDialect(db);
	const column = alias ? `${alias}.record` : 'record';
	return `COALESCE(${dialect.jsonExtract(column, 'completedAt')}, ${dialect.jsonExtract(column, 'addedAt')})`;
}

export function itemWatchedDay(db: Database, alias?: string) {
	return `julianday(${itemWatchedAt(db, alias)})`;
}

const INDEX_PREFIX = 'idx_watch_';

export function watchIndexStatements(db: Database) {
	const field = (path: string) => getDialect(db).jsonExtract('record', path);
	const review = recordsTableName('review');
	const listItem = recordsTableName('listItem');
	return [
		// Diary and friends' activity: one person's logs, newest watch first.
		`CREATE INDEX IF NOT EXISTS idx_watch_review_did_day ON ${review}
		   (did, ${reviewWatchedDay(db)}, time_us, uri) WHERE ${LIVE}`,
		`CREATE INDEX IF NOT EXISTS idx_watch_listItem_did_day ON ${listItem}
		   (did, ${itemWatchedDay(db)}, time_us, uri) WHERE ${LIVE}`,
		// One person's logs of one title ("has a review", rewatches).
		`CREATE INDEX IF NOT EXISTS idx_watch_review_did_media ON ${review}
		   (did, ${field('creativeWorkType')}, ${field('identifiers.tmdbId')})`,
		`CREATE INDEX IF NOT EXISTS idx_watch_listItem_did_media ON ${listItem}
		   (did, ${field('creativeWorkType')}, ${field('identifiers.tmdbId')})`
	];
}

const indexName = (statement: string) => /INDEX IF NOT EXISTS (\w+)/.exec(statement)![1];

/** Watch's indexes that exist now, by name. */
async function existingWatchIndexes(db: Database) {
	const rows = await db
		.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE ?`)
		.bind(`${INDEX_PREFIX}%`)
		.all<{ name: string }>();
	return rows.results.map((row) => row.name);
}

export const applyWatchIndexes: SchemaModule = async (db) => {
	if ((await getMeta(db, META_KEY)) === INDEX_VERSION) return;
	const statements = watchIndexStatements(db);
	const wanted = new Set(statements.map(indexName));
	for (const name of await existingWatchIndexes(db)) {
		if (!wanted.has(name)) await db.prepare(`DROP INDEX IF EXISTS ${name}`).run();
	}
	for (const statement of statements) await db.prepare(statement).run();
	await setMeta(db, META_KEY, INDEX_VERSION);
};

/** Removes Watch's indexes (benchmark baselines and tests). */
export async function dropWatchIndexes(db: Database) {
	for (const name of await existingWatchIndexes(db)) {
		await db.prepare(`DROP INDEX IF EXISTS ${name}`).run();
	}
	await db.prepare(`DELETE FROM _contrail_meta WHERE key = ?`).bind(META_KEY).run();
}
