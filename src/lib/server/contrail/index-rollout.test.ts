import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Contrail, optimizeDatabase, type Database } from '@atmo-dev/contrail';
import { createSqliteDatabase } from '@atmo-dev/contrail/sqlite';
import { config } from '$lib/contrail.config';
import { lexicons } from '../../../../lexicons/generated';
import {
	INDEX_META_KEY,
	INDEX_VERSION,
	LEGACY_INDEX_META_KEY,
	applyWatchIndexes,
	dropWatchIndexes,
	watchIndexStatements
} from './indexes';

/**
 * Rolling out a new index set next to the Worker that is live now (index
 * version 1, commit 8e0fa13). Both run against one database while a deploy
 * or a rollback is in progress, in any order of cold starts.
 */
const LEGACY_KEY = LEGACY_INDEX_META_KEY;
const ADDED = /^idx_watch_review_written_(time|media|liked)$/;
const indexName = (statement: string) => /INDEX IF NOT EXISTS (\w+)/.exec(statement)![1];
/** What the version 1 Worker creates and its queries name. */
const LEGACY_INDEXES = [
	'idx_watch_listItem_did_day',
	'idx_watch_listItem_did_latest',
	'idx_watch_listItem_did_media',
	'idx_watch_listItem_did_time',
	'idx_watch_review_did_day',
	'idx_watch_review_did_media',
	'idx_watch_review_did_time',
	'idx_watch_review_did_written'
];

/**
 * The index step of the version 1 Worker, as deployed (8e0fa13): one shared
 * key, drop what it does not know, create its own eight, record '1'.
 */
async function legacyApply(db: Database) {
	const current = await db
		.prepare('SELECT value FROM _contrail_meta WHERE key = ?')
		.bind(LEGACY_KEY)
		.first<{ value: string }>();
	if (current?.value === '1') return;
	const statements = watchIndexStatements(db).filter(
		(statement) => !ADDED.test(indexName(statement))
	);
	const wanted = new Set(statements.map(indexName));
	const existing = await db
		.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE ?`)
		.bind('idx_watch_%')
		.all<{ name: string }>();
	for (const { name } of existing.results) {
		if (!wanted.has(name)) await db.prepare(`DROP INDEX IF EXISTS ${name}`).run();
	}
	for (const statement of statements) await db.prepare(statement).run();
	await optimizeDatabase(db);
	await db
		.prepare(
			`INSERT INTO _contrail_meta (key, value) VALUES (?, ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value`
		)
		.bind(LEGACY_KEY, '1')
		.run();
}

let dir: string;
let db: Database;

beforeEach(async () => {
	dir = mkdtempSync(path.join(tmpdir(), 'watch-index-rollout-'));
	db = createSqliteDatabase(path.join(dir, 'db.sqlite'));
	await new Contrail({ ...config, lexicons }).init(db);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function indexes() {
	const rows = await db
		.prepare(
			`SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_watch_%' ORDER BY name`
		)
		.all<{ name: string }>();
	return rows.results.map((row) => row.name);
}
const added = async () => (await indexes()).filter((name) => ADDED.test(name));
const ALL = () => watchIndexStatements(db).map(indexName).sort();

async function legacyKey() {
	const row = await db
		.prepare('SELECT value FROM _contrail_meta WHERE key = ?')
		.bind(LEGACY_KEY)
		.first<{ value: string }>();
	return row?.value ?? null;
}

type Hook = (sql: string, bindings: unknown[]) => Promise<void> | void;
/** Runs `hook` before each statement executes. */
function hooked(inner: Database, hook: Hook): Database {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const wrap = (statement: any, sql: string, bindings: unknown[]): any => ({
		...statement,
		bind: (...values: unknown[]) => wrap(statement.bind(...values), sql, values),
		run: async () => (await hook(sql.trim(), bindings), statement.run()),
		all: async () => (await hook(sql.trim(), bindings), statement.all()),
		first: async () => (await hook(sql.trim(), bindings), statement.first())
	});
	return { ...inner, prepare: (sql: string) => wrap(inner.prepare(sql), sql, []) } as Database;
}

/** Whether a statement records this version's own marker (its last write). */
const recordsOwnMarker = (sql: string, bindings: unknown[]) =>
	sql.startsWith('INSERT INTO _contrail_meta') && bindings[0] === INDEX_META_KEY;

/** The statements one cold start runs. */
async function coldStart(apply: (db: Database) => Promise<void> = applyWatchIndexes) {
	const statements: string[] = [];
	await apply(hooked(db, (sql) => void statements.push(sql)));
	return statements;
}

/** The operator's pre-create step: `scripts/watch-indexes-sql.ts`, which writes no key. */
async function preCreate() {
	for (const statement of watchIndexStatements(db)) await db.prepare(statement).run();
	await db.prepare('PRAGMA optimize').run();
}

const writes = (statements: string[]) =>
	statements.filter((sql) => /^(CREATE|DROP|INSERT|UPDATE|DELETE|PRAGMA)/i.test(sql));

describe('index rollout next to the version 1 Worker', () => {
	it('survives old, new and old cold starts in turn without dropping or rebuilding', async () => {
		await legacyApply(db);
		// Keeping the shared key at '1' relies on this list still holding these.
		expect(await indexes()).toEqual(LEGACY_INDEXES);
		await preCreate();
		// Still only the old Worker: it leaves the pre-created indexes alone.
		expect(writes(await coldStart(legacyApply))).toEqual([]);
		expect(await indexes()).toEqual(ALL());

		await coldStart();
		for (let round = 0; round < 3; round++) {
			// Overlap or rollback: the old Worker cold starts again.
			expect(writes(await coldStart(legacyApply)), `old, round ${round}`).toEqual([]);
			expect(await indexes()).toEqual(ALL());
			// Forward again: nothing to build, one read.
			const statements = await coldStart();
			expect(writes(statements), `new, round ${round}`).toEqual([]);
			expect(statements).toHaveLength(1);
		}
		expect(await legacyKey()).toBe('1');
	});

	it.each([
		['is 1, as rolled out', true],
		['is missing, so the old Worker drops', false]
	])(
		'ends with every index when an old cold start lands between two new ones and the shared key %s',
		async (_name, pinned) => {
			await legacyApply(db);
			await preCreate();
			if (!pinned) {
				await db.prepare('DELETE FROM _contrail_meta WHERE key = ?').bind(LEGACY_KEY).run();
			}

			// New isolate B stops just before `at`.
			const interleave = async (at: (sql: string, bindings: unknown[]) => unknown) => {
				let reached!: () => void;
				let release!: () => void;
				const paused = new Promise<void>((resolve) => (reached = resolve));
				const go = new Promise<void>((resolve) => (release = resolve));
				let gated = false;
				const b = applyWatchIndexes(
					hooked(db, async (sql, bindings) => {
						if (gated || !at(sql, bindings)) return;
						gated = true;
						reached();
						await go;
					})
				);
				// B may have nothing left to do; then there is nothing to interleave.
				const state = await Promise.race([
					paused.then(() => 'paused' as const),
					b.then(() => 'done' as const)
				]);
				if (state === 'paused') {
					// The old Worker cold starts; with the key missing it drops the new three.
					if (!pinned) {
						await db.prepare('DELETE FROM _contrail_meta WHERE key = ?').bind(LEGACY_KEY).run();
					}
					await legacyApply(db);
					release();
					await b;
				}
				return state;
			};

			// Paused before its statistics pass: B itself notices and rebuilds.
			expect(await interleave((sql) => sql.startsWith('PRAGMA optimize'))).toBe('paused');
			expect(await indexes()).toEqual(ALL());

			// Paused before its very last write: B records itself as applied over
			// whatever the old Worker did. The next new cold start must repair it.
			await db.prepare('DELETE FROM _contrail_meta WHERE key = ?').bind(INDEX_META_KEY).run();
			expect(await interleave(recordsOwnMarker)).toBe('paused');
			if (!pinned) expect(await added()).toEqual([]);
			await coldStart();
			expect(await indexes()).toEqual(ALL());
			expect(writes(await coldStart(legacyApply))).toEqual([]);
			expect(await indexes()).toEqual(ALL());
			expect(await coldStart()).toHaveLength(1);
		}
	);

	it('rebuilds missing indexes even when its own marker says they were applied', async () => {
		await coldStart();
		expect(await indexes()).toEqual(ALL());
		const marker = await db
			.prepare('SELECT value FROM _contrail_meta WHERE key = ?')
			.bind(INDEX_META_KEY)
			.first<{ value: string }>();
		expect(marker?.value).toBe(INDEX_VERSION);
		expect(INDEX_META_KEY).not.toBe(LEGACY_KEY);
		expect(await legacyKey()).toBe('1');

		// Dropped behind its back (an old Worker, an operator), markers untouched.
		for (const name of await added()) await db.prepare(`DROP INDEX ${name}`).run();
		const statements = await coldStart();
		expect(await indexes()).toEqual(ALL());
		expect(statements.filter((sql) => sql.startsWith('CREATE INDEX')).length).toBeGreaterThan(0);
		// And one of the older eight.
		await db.prepare('DROP INDEX idx_watch_review_did_day').run();
		await coldStart();
		expect(await indexes()).toEqual(ALL());
		expect(await coldStart()).toHaveLength(1);
	});

	it('sets up a fresh database so that a rollback to the old Worker drops nothing', async () => {
		expect(await indexes()).toEqual([]);
		expect(await legacyKey()).toBeNull();
		await coldStart();
		expect(await indexes()).toEqual(ALL());
		expect(writes(await coldStart(legacyApply))).toEqual([]);
		expect(await indexes()).toEqual(ALL());
		expect(await coldStart()).toHaveLength(1);
	});

	it.each([
		['missing', null],
		['left at 2 by the earlier draft of this change', '2'],
		['unknown', 'garbage']
	])('repairs a shared version key that is %s', async (_name, value) => {
		await legacyApply(db);
		await preCreate();
		if (value === null) {
			await db.prepare('DELETE FROM _contrail_meta WHERE key = ?').bind(LEGACY_KEY).run();
		} else {
			await db
				.prepare('UPDATE _contrail_meta SET value = ? WHERE key = ?')
				.bind(value, LEGACY_KEY)
				.run();
		}
		await coldStart();
		expect(await legacyKey()).toBe('1');
		expect(writes(await coldStart(legacyApply))).toEqual([]);
		expect(await indexes()).toEqual(ALL());
	});

	it('heals after an old cold start that found no usable shared key', async () => {
		await coldStart();
		await db.prepare('DELETE FROM _contrail_meta WHERE key = ?').bind(LEGACY_KEY).run();
		// The old Worker drops what it does not know and records 1.
		await legacyApply(db);
		expect(await added()).toEqual([]);
		await coldStart();
		expect(await indexes()).toEqual(ALL());
		expect(writes(await coldStart(legacyApply))).toEqual([]);
		expect(await indexes()).toEqual(ALL());
	});

	it.each([
		['the second new index', /^CREATE INDEX IF NOT EXISTS idx_watch_review_written_media/],
		['the last new index', /^CREATE INDEX IF NOT EXISTS idx_watch_review_written_liked/],
		['PRAGMA optimize', /^PRAGMA optimize/],
		['recording the result', /^INSERT INTO _contrail_meta/],
		['the first read', /^SELECT/]
	])('retries after failing at %s, and the old Worker copes meanwhile', async (_name, at) => {
		await legacyApply(db);
		let failed = false;
		await expect(
			applyWatchIndexes(
				hooked(db, (sql) => {
					if (failed || !at.test(sql)) return;
					failed = true;
					throw new Error('D1_ERROR: injected');
				})
			)
		).rejects.toThrow('injected');
		expect(failed).toBe(true);
		const partial = await indexes();

		// The old Worker neither drops the partial set nor is disturbed by it.
		expect(writes(await coldStart(legacyApply))).toEqual([]);
		expect(await indexes()).toEqual(partial);

		// The failed isolate did not mark itself complete: the next start finishes.
		const retry = await coldStart();
		expect(await indexes()).toEqual(ALL());
		expect(retry.length).toBeGreaterThan(1);
		expect(await coldStart()).toHaveLength(1);
		expect(writes(await coldStart(legacyApply))).toEqual([]);
		expect(await indexes()).toEqual(ALL());
	});

	it('leaves indexes it does not know alone, so a later version can roll back to this one', async () => {
		await coldStart();
		await db
			.prepare('CREATE INDEX idx_watch_review_from_a_later_version ON records_review (rkey)')
			.run();
		await dropMarkers();
		await coldStart();
		expect(await indexes()).toContain('idx_watch_review_from_a_later_version');
		expect(await coldStart()).toHaveLength(1);
	});

	it('rebuilds everything after the indexes and markers were removed by hand', async () => {
		await coldStart();
		await dropWatchIndexes(db);
		expect(await indexes()).toEqual([]);
		expect(await legacyKey()).toBeNull();
		await coldStart();
		expect(await indexes()).toEqual(ALL());
		expect(await coldStart()).toHaveLength(1);
	});
});

async function dropMarkers() {
	await db.prepare(`DELETE FROM _contrail_meta WHERE key LIKE 'watch_indexes%'`).run();
}
