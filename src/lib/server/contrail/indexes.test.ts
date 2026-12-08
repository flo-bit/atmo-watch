import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Contrail, recordsTableName, type Database } from '@atmo-dev/contrail';
import { createSqliteDatabase } from '@atmo-dev/contrail/sqlite';
import { config } from '$lib/contrail.config';
import { lexicons } from '../../../../lexicons/generated';
import { diaryResponse } from './diary';
import { queryActivity, writtenByActorsSource } from './friends';
import { applyWatchIndexes, dropWatchIndexes, watchIndexStatements } from './indexes';
import { profileFilmsResponse, profileStatsResponse } from './profile';

const ALICE = 'did:plc:alice';
let dir: string;
let db: Database;
let captured: { sql: string; bindings: unknown[] }[] = [];

/** Records statements so their query plans can be checked. */
function recording(inner: Database): Database {
	return {
		...inner,
		prepare(sql: string) {
			const statement = inner.prepare(sql);
			return {
				...statement,
				bind(...bindings: unknown[]) {
					captured.push({ sql, bindings });
					return statement.bind(...bindings);
				}
			};
		}
	} as Database;
}

function plan(sql: string, bindings: unknown[]) {
	return (
		db
			.prepare(`EXPLAIN QUERY PLAN ${sql}`)
			.bind(...bindings)
			.all<{ detail: string }>() as Promise<{ results: { detail: string }[] }>
	).then((result) => result.results.map((row) => row.detail));
}

beforeAll(async () => {
	dir = mkdtempSync(path.join(tmpdir(), 'watch-indexes-'));
	db = createSqliteDatabase(path.join(dir, 'db.sqlite'));
	await new Contrail({ ...config, lexicons }).init(db);
	await applyWatchIndexes(db);
	// A little data, so the planner sees non-empty per-person indexes.
	const insert = db.prepare(
		`INSERT INTO ${recordsTableName('review')} (uri, did, rkey, cid, record, time_us, indexed_at)
		 VALUES (?, ?, ?, 'cid', ?, ?, 0)`
	);
	for (let i = 0; i < 50; i++) {
		await insert
			.bind(
				`at://${ALICE}/social.popfeed.feed.review/r${i}`,
				ALICE,
				`r${i}`,
				JSON.stringify({
					creativeWorkType: 'movie',
					identifiers: { tmdbId: String(i) },
					createdAt: `2026-0${1 + (i % 9)}-01T12:00:00.000Z`,
					rating: 1 + (i % 10),
					text: i % 3 ? '' : 'Good'
				}),
				i
			)
			.run();
	}
	await db.prepare('ANALYZE').run();
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('Watch indexes', () => {
	it('creates every index once, and recreates them after the version changes', async () => {
		const names = async () =>
			(
				await db
					.prepare(
						`SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_watch_%'`
					)
					.all<{ name: string }>()
			).results.map((row) => row.name);
		expect((await names()).length).toBe(watchIndexStatements(db).length);
		await dropWatchIndexes(db);
		expect(await names()).toEqual([]);
		await applyWatchIndexes(db);
		expect((await names()).length).toBe(watchIndexStatements(db).length);
	});

	it('serves the per-person queries from them', async () => {
		const expectIndex = async (run: () => Promise<unknown>, index: RegExp) => {
			captured = [];
			await run();
			const plans = await Promise.all(captured.map(({ sql, bindings }) => plan(sql, bindings)));
			expect(plans.flat().join('\n')).toMatch(index);
		};
		const recorded = recording(db);
		const params = (values: Record<string, string>) => new URLSearchParams(values);
		await expectIndex(
			() => diaryResponse(recorded, params({ actor: ALICE })),
			/idx_watch_review_did_day/
		);
		await expectIndex(
			() => profileFilmsResponse(recorded, params({ actor: ALICE })),
			/COVERING INDEX idx_watch_review_did_media/
		);
		await expectIndex(
			() => profileStatsResponse(recorded, params({ actor: ALICE })),
			/COVERING INDEX idx_watch_review_did_media/
		);
		await expectIndex(
			() => queryActivity(recorded, [ALICE, 'did:plc:bob'], 12),
			/idx_watch_review_did_day \(did=\? AND <expr>>\?\)/
		);
		const source = await writtenByActorsSource(db, params({ actors: ALICE }));
		expect(source.joins).toBe('INDEXED BY idx_watch_review_did_written');
		const written = await plan(
			`SELECT r.uri FROM ${recordsTableName('review')} r ${source.joins}
			  WHERE ${source.conditions!.join(' AND ')} ORDER BY r.time_us DESC, r.uri ASC LIMIT 3`,
			source.params!
		);
		expect(written.join('\n')).toMatch(/idx_watch_review_did_written/);
	});
});
