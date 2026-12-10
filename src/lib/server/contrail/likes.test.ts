import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Contrail, recordsTableName, type Database } from '@atmo-dev/contrail';
import { createHandler } from '@atmo-dev/contrail/server';
import { createSqliteDatabase } from '@atmo-dev/contrail/sqlite';
import { config } from '$lib/contrail.config';
import { lexicons } from '../../../../lexicons/generated';

const VIEWER = 'did:plc:viewer';
const OTHER = 'did:plc:other';
const review = (n: number) => `at://did:plc:author/social.popfeed.feed.review/r${n}`;
let dir: string;
let db: Database;
let handle: ReturnType<typeof createHandler>;

beforeAll(async () => {
	dir = mkdtempSync(path.join(tmpdir(), 'watch-likes-'));
	db = createSqliteDatabase(path.join(dir, 'db.sqlite'));
	const contrail = new Contrail({ ...config, lexicons });
	await contrail.init(db);
	handle = createHandler(contrail, { lexicons });
	const insert = db.prepare(
		`INSERT INTO ${recordsTableName('like')} (uri, did, rkey, cid, record, time_us, indexed_at)
		 VALUES (?, ?, ?, ?, ?, ?, 0)`
	);
	// Others like reviews 1-20 (and many more); the viewer likes 2 and 5, and 7 only as a
	// deleted record.
	let n = 0;
	const like = (did: string, subject: string, cid: string | null = 'cid') =>
		insert
			.bind(
				`at://${did}/social.popfeed.feed.like/l${++n}`,
				did,
				`l${n}`,
				cid,
				cid
					? JSON.stringify({ subjectUri: subject, subjectType: 'review', createdAt: '2026-11-01' })
					: null,
				n
			)
			.run();
	for (let i = 1; i <= 20; i++) await like(OTHER, review(i));
	await like(VIEWER, review(2));
	await like(VIEWER, review(5));
	await like(VIEWER, review(7), null);
	for (let i = 0; i < 2_000; i++) await like(`did:plc:someone${i % 400}`, review(100 + i));
	await db.prepare('ANALYZE').run();
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function viewerLikes(params: URLSearchParams) {
	const response = await handle(
		new Request(`https://atmo.watch/xrpc/watch.atmo.like.getViewerLikes?${params}`),
		db
	);
	return { status: response.status, body: (await response.json()) as { likes?: unknown[] } };
}

function params(actor: string, subjects: string[]) {
	const query = new URLSearchParams({ actor });
	for (const subject of subjects) query.append('subjectUris', subject);
	return query;
}

describe('getViewerLikes', () => {
	it("returns only the viewer's own likes of the given records", async () => {
		const { status, body } = await viewerLikes(params(VIEWER, [1, 2, 5, 7, 9].map(review)));
		expect(status).toBe(200);
		expect(body.likes).toEqual([
			{ uri: `at://${VIEWER}/social.popfeed.feed.like/l22`, subjectUri: review(5) },
			{ uri: `at://${VIEWER}/social.popfeed.feed.like/l21`, subjectUri: review(2) }
		]);
	});

	it('rejects bad input and answers an empty question without a query', async () => {
		expect((await viewerLikes(params('alice.test', [review(1)]))).status).toBe(400);
		expect((await viewerLikes(params(VIEWER, ['https://example.com']))).status).toBe(400);
		expect((await viewerLikes(params(VIEWER, ['at://did:plc:author']))).status).toBe(400);
		const tooMany = Array.from({ length: 101 }, (_, i) => review(i));
		expect((await viewerLikes(params(VIEWER, tooMany))).status).toBe(400);
		expect((await viewerLikes(params(VIEWER, []))).body).toEqual({ likes: [] });
	});

	it("reads through an index (the viewer's likes or the records' likes), never everyone's", async () => {
		const captured: { sql: string; bindings: unknown[] }[] = [];
		const recording = {
			...db,
			prepare(sql: string) {
				const statement = db.prepare(sql);
				return {
					...statement,
					bind(...bindings: unknown[]) {
						captured.push({ sql, bindings });
						return statement.bind(...bindings);
					}
				};
			}
		} as Database;
		await handle(
			new Request(
				`https://atmo.watch/xrpc/watch.atmo.like.getViewerLikes?${params(VIEWER, [review(1)])}`
			),
			recording
		);
		const statement = captured.find(({ sql }) => sql.includes('json_each'));
		expect(statement).toBeDefined();
		const plan = await db
			.prepare(`EXPLAIN QUERY PLAN ${statement!.sql}`)
			.bind(...statement!.bindings)
			.all<{ detail: string }>();
		const details = plan.results.map((row) => row.detail).join('\n');
		expect(details).toMatch(/SEARCH l USING INDEX idx_like_(subjectUri_time_uri|did) /);
		expect(details).not.toMatch(/SCAN l/);
	});
});
