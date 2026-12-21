import {
	getDialect,
	optimizeDatabase,
	recordsTableName,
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
export const INDEX_META_KEY = 'watch_indexes_version';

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
/** Named by `listWrittenByActors` and friends' activity. */
export const WRITTEN_REVIEWS_INDEX = `${INDEX_PREFIX}review_did_written`;
export const REVIEW_DAY_INDEX = `${INDEX_PREFIX}review_did_day`;
export const ITEM_LATEST_INDEX = `${INDEX_PREFIX}listItem_did_latest`;

/** Non-empty `text` after trimming, as `listWrittenRecords` defines it. */
export function hasTextSql(text: string) {
	const whitespace =
		'CHAR(9, 10, 11, 12, 13, 32, 133, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279)';
	return `TRIM(COALESCE(${text}, ''), ${whitespace}) <> ''`;
}

/**
 * The later of a list item's two dates. Liked and watchlist items are dated by
 * `addedAt`, watched items by `completedAt`; this bounds both from above, so
 * friends' activity can skip old items through one index.
 */
export function itemLatestDay(db: Database, alias?: string) {
	const column = alias ? `${alias}.record` : 'record';
	const addedAt = getDialect(db).jsonExtract(column, 'addedAt');
	return `MAX(COALESCE(${itemWatchedDay(db, alias)}, 0), COALESCE(julianday(${addedAt}), 0))`;
}

export function watchIndexStatements(db: Database) {
	const field = (path: string) => getDialect(db).jsonExtract('record', path);
	const review = recordsTableName('review');
	const listItem = recordsTableName('listItem');
	return [
		// Contrail's `listRecords?actor=` order (`time_us DESC, uri ASC`): a page
		// is read in order instead of sorting the person's whole history.
		`CREATE INDEX IF NOT EXISTS ${INDEX_PREFIX}review_did_time ON ${review} (did, time_us DESC, uri)`,
		`CREATE INDEX IF NOT EXISTS ${INDEX_PREFIX}listItem_did_time ON ${listItem} (did, time_us DESC, uri)`,
		// `listWrittenRecords` / `listWrittenByActors`: written reviews only.
		`CREATE INDEX IF NOT EXISTS ${WRITTEN_REVIEWS_INDEX} ON ${review}
		   (did, time_us DESC, uri) WHERE ${hasTextSql(field('text'))}`,
		// `listWrittenRecords` without an actor: the newest written reviews of
		// everyone, of one title, and one title's most liked, each read in order
		// without passing the logs that have no text (most of an import).
		// `count_like` is Contrail's count column of the `likes` relation.
		`CREATE INDEX IF NOT EXISTS ${INDEX_PREFIX}review_written_time ON ${review}
		   (time_us DESC, uri) WHERE ${hasTextSql(field('text'))}`,
		`CREATE INDEX IF NOT EXISTS ${INDEX_PREFIX}review_written_media ON ${review}
		   (${field('creativeWorkType')}, ${field('identifiers.tmdbId')}, time_us DESC, uri) WHERE ${hasTextSql(field('text'))}`,
		`CREATE INDEX IF NOT EXISTS ${INDEX_PREFIX}review_written_liked ON ${review}
		   (${field('creativeWorkType')}, ${field('identifiers.tmdbId')}, count_like DESC, time_us DESC, uri)
		   WHERE ${hasTextSql(field('text'))}`,
		// Diary and friends' activity: one person's logs by watched day.
		`CREATE INDEX IF NOT EXISTS ${REVIEW_DAY_INDEX} ON ${review}
		   (did, ${reviewWatchedDay(db)}, uri)`,
		`CREATE INDEX IF NOT EXISTS ${INDEX_PREFIX}listItem_did_day ON ${listItem}
		   (did, ${itemWatchedDay(db)}, uri)`,
		`CREATE INDEX IF NOT EXISTS ${ITEM_LATEST_INDEX} ON ${listItem}
		   (did, ${itemLatestDay(db)})`,
		// Profile films/stats and "has a review": one person's logs of each
		// title, with the fields those queries read, so SQLite answers from the
		// index instead of parsing every record.
		`CREATE INDEX IF NOT EXISTS ${INDEX_PREFIX}review_did_media ON ${review}
		   (did, ${field('creativeWorkType')}, ${field('identifiers.tmdbId')}, ${field('createdAt')},
		    ${field('rating')}, ${field('releaseDate')}, time_us, uri, cid)`,
		`CREATE INDEX IF NOT EXISTS ${INDEX_PREFIX}listItem_did_media ON ${listItem}
		   (did, ${field('listUri')}, ${field('creativeWorkType')}, ${field('identifiers.tmdbId')},
		    ${field('completedAt')}, ${field('addedAt')}, ${field('releaseDate')}, time_us, uri, cid)`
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
	const current = await db
		.prepare('SELECT value FROM _contrail_meta WHERE key = ?')
		.bind(INDEX_META_KEY)
		.first<{ value: string }>();
	if (current?.value === INDEX_VERSION) return;
	const statements = watchIndexStatements(db);
	const wanted = new Set(statements.map(indexName));
	for (const name of await existingWatchIndexes(db)) {
		if (!wanted.has(name)) await db.prepare(`DROP INDEX IF EXISTS ${name}`).run();
	}
	for (const statement of statements) await db.prepare(statement).run();
	// New indexes have no planner statistics until the next scheduled
	// `PRAGMA optimize`; without them SQLite may pick a worse index.
	await optimizeDatabase(db);
	await db
		.prepare(
			`INSERT INTO _contrail_meta (key, value) VALUES (?, ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value`
		)
		.bind(INDEX_META_KEY, INDEX_VERSION)
		.run();
};

/** Removes Watch's indexes (benchmark baselines and tests). */
export async function dropWatchIndexes(db: Database) {
	for (const name of await existingWatchIndexes(db)) {
		await db.prepare(`DROP INDEX IF EXISTS ${name}`).run();
	}
	await db.prepare(`DELETE FROM _contrail_meta WHERE key = ?`).bind(INDEX_META_KEY).run();
}
