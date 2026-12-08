import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Contrail, recordsTableName, type Database } from '@atmo-dev/contrail';
import { createHandler } from '@atmo-dev/contrail/server';
import { createSqliteDatabase } from '@atmo-dev/contrail/sqlite';
import { config } from '$lib/contrail.config';
import { lexicons } from '../../../../lexicons/generated';
import { applyWatchIndexes } from './indexes';

const ALICE = 'did:plc:alice';
const BOB = 'did:plc:bob';
const CAROL = 'did:plc:carol';
let dir: string;
let db: Database;
let handle: ReturnType<typeof createHandler>;
const captured: { sql: string; bindings: unknown[] }[] = [];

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

beforeAll(async () => {
	dir = mkdtempSync(path.join(tmpdir(), 'watch-written-'));
	db = createSqliteDatabase(path.join(dir, 'db.sqlite'));
	const contrail = new Contrail({ ...config, lexicons });
	await contrail.init(db);
	await applyWatchIndexes(db);
	handle = createHandler(contrail, { lexicons });
	const insert = db.prepare(
		`INSERT INTO ${recordsTableName('review')} (uri, did, rkey, cid, record, time_us, indexed_at)
		 VALUES (?, ?, ?, 'cid', ?, ?, 0)`
	);
	// 30 reviews in turn by Alice, Bob and Carol; every third has no text.
	// Two share a time, to check the uri tie-break across pages.
	for (let i = 0; i < 30; i++) {
		const did = [ALICE, BOB, CAROL][i % 3];
		await insert
			.bind(
				`at://${did}/social.popfeed.feed.review/r${String(i).padStart(2, '0')}`,
				did,
				`r${String(i).padStart(2, '0')}`,
				JSON.stringify({
					creativeWorkType: 'movie',
					identifiers: { tmdbId: String(i + 1) },
					title: `Film ${i}`,
					createdAt: '2026-11-01T12:00:00.000Z',
					text: i % 4 === 3 ? '  ' : `Review ${i}`
				}),
				i === 11 ? 10 : i
			)
			.run();
	}
	await db.prepare('ANALYZE').run();
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function written(params: Record<string, string>, database = db) {
	const query = new URLSearchParams({ actors: `${ALICE},${BOB}`, order: 'desc', ...params });
	const response = await handle(
		new Request(`https://atmo.watch/xrpc/watch.atmo.review.listWrittenByActors?${query}`),
		database
	);
	expect(response.status).toBe(200);
	return (await response.json()) as { records: { uri: string; did: string }[]; cursor?: string };
}

describe('listWrittenByActors cursor', () => {
	it('pages through every written review of the given people, newest first, without repeats', async () => {
		const all = await written({ limit: '100' });
		const pages: string[] = [];
		let cursor: string | undefined;
		let count = 0;
		do {
			const page = await written({ limit: '4', ...(cursor ? { cursor } : {}) });
			expect(page.records.length).toBeLessThanOrEqual(4);
			pages.push(...page.records.map((record) => record.uri));
			cursor = page.cursor;
			count++;
		} while (cursor && count < 20);

		expect(pages).toEqual(all.records.map((record) => record.uri));
		expect(new Set(pages).size).toBe(pages.length);
		// Alice and Bob each have 10, minus those without text; Carol is not asked for.
		expect(all.records.every((record) => record.did === ALICE || record.did === BOB)).toBe(true);
		expect(all.records).toHaveLength(15);
		expect(all.records.map((record) => record.uri).slice(0, 2)).toEqual([
			`at://${BOB}/social.popfeed.feed.review/r28`,
			// r27 is Alice's but has no text; r26 is Carol's.
			`at://${BOB}/social.popfeed.feed.review/r25`
		]);
	});

	it('reads a later page through the per-person written index', async () => {
		const first = await written({ limit: '3' });
		captured.length = 0;
		await written({ limit: '3', cursor: first.cursor! }, recording(db));
		const statement = captured.find(({ sql }) => sql.includes('INDEXED BY'));
		expect(statement).toBeDefined();
		const plan = await db
			.prepare(`EXPLAIN QUERY PLAN ${statement!.sql}`)
			.bind(...statement!.bindings)
			.all<{ detail: string }>();
		const details = plan.results.map((row) => row.detail).join('\n');
		// Each person's range is entered at the cursor, not read from the start.
		expect(details).toMatch(
			/SEARCH r USING INDEX idx_watch_review_did_written \(did=\? AND time_us<\?\)/
		);
	});
});
