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
 * applies its own `SchemaModule`s. Each isolate does one read: the index names
 * that exist and the two markers. Only when something is missing does it
 * create indexes. See `applyWatchIndexes` for how versions share a database.
 * Keep DEVELOPMENT.md's production steps in sync.
 *
 * Query expressions must match these index expressions exactly
 * (`reviewWatchedDay`, `itemWatchedDay`), or SQLite cannot use them.
 */
export const INDEX_VERSION = '2';
/**
 * This version's own marker: its indexes exist and have planner statistics.
 * One key per version, so two versions never overwrite each other's.
 */
export const INDEX_META_KEY = `watch_indexes_applied_v${INDEX_VERSION}`;
/**
 * The key the version 1 Worker reads. It drops every `idx_watch_*` index it
 * does not know unless this is '1', so it is kept at '1' and never written
 * with anything else.
 */
export const LEGACY_INDEX_META_KEY = 'watch_indexes_version';
const LEGACY_INDEX_VERSION = '1';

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

type IndexState = { names: Set<string>; applied: boolean; legacy: string | null };

/** The `idx_watch_*` indexes that exist and both markers, in one statement. */
async function readIndexState(db: Database): Promise<IndexState> {
	const row = await db
		.prepare(
			`SELECT (SELECT json_group_array(name) FROM sqlite_master
			          WHERE type = 'index' AND name LIKE ?) AS names,
			        (SELECT value FROM _contrail_meta WHERE key = ?) AS applied,
			        (SELECT value FROM _contrail_meta WHERE key = ?) AS legacy`
		)
		.bind(`${INDEX_PREFIX}%`, INDEX_META_KEY, LEGACY_INDEX_META_KEY)
		.first<{ names: string; applied: string | null; legacy: string | null }>();
	return {
		names: new Set(JSON.parse(row?.names ?? '[]') as string[]),
		applied: row?.applied === INDEX_VERSION,
		legacy: row?.legacy ?? null
	};
}

function setMeta(db: Database, key: string, value: string) {
	return db
		.prepare(
			`INSERT INTO _contrail_meta (key, value) VALUES (?, ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value`
		)
		.bind(key, value)
		.run();
}

/**
 * Creates the indexes that are missing. Different versions of Watch run
 * against one database during a deploy or a rollback, so this only ever adds:
 *
 * - It is done only when every index exists, whatever the markers say. A
 *   marker without its indexes is repaired on the next cold start.
 * - It never drops an index. Remove a retired one by hand (DEVELOPMENT.md),
 *   and give an index whose definition changes a new name.
 * - Its own marker is one key per version. The version 1 Worker's shared key
 *   stays '1', which makes that Worker leave every index alone. That is safe
 *   only while this list contains version 1's eight indexes unchanged.
 */
export const applyWatchIndexes: SchemaModule = async (db) => {
	const statements = watchIndexStatements(db);
	const createMissing = async (existing: Set<string>) => {
		const missing = statements.filter((statement) => !existing.has(indexName(statement)));
		for (const statement of missing) await db.prepare(statement).run();
		return missing.length;
	};

	const state = await readIndexState(db);
	const created = await createMissing(state.names);
	const pinned = state.legacy === LEGACY_INDEX_VERSION;
	if (!created && pinned && state.applied) return;
	// After the creates: a version 1 Worker that finds '1' creates nothing, and
	// its own queries need its indexes.
	if (!pinned) await setMeta(db, LEGACY_INDEX_META_KEY, LEGACY_INDEX_VERSION);
	// New indexes have no planner statistics until the next scheduled
	// `PRAGMA optimize`; without them SQLite may pick a worse index.
	await optimizeDatabase(db);
	// A version 1 cold start that began before the shared key was '1' may have
	// dropped indexes meanwhile. It cannot once the key is '1'.
	if (!pinned) await createMissing((await readIndexState(db)).names);
	await setMeta(db, INDEX_META_KEY, INDEX_VERSION);
};

/** Removes Watch's indexes (benchmark baselines and tests). */
export async function dropWatchIndexes(db: Database) {
	for (const name of await existingWatchIndexes(db)) {
		await db.prepare(`DROP INDEX IF EXISTS ${name}`).run();
	}
	await db
		.prepare(`DELETE FROM _contrail_meta WHERE key IN (?, ?)`)
		.bind(INDEX_META_KEY, LEGACY_INDEX_META_KEY)
		.run();
}
