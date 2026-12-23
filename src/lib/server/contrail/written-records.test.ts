import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Contrail, recordsTableName, type Database } from '@atmo-dev/contrail';
import { createHandler } from '@atmo-dev/contrail/server';
import { createSqliteDatabase } from '@atmo-dev/contrail/sqlite';
import { config } from '$lib/contrail.config';
import { lexicons } from '../../../../lexicons/generated';
import {
	INDEX_META_KEY,
	applyWatchIndexes,
	dropWatchIndexes,
	watchIndexStatements
} from './indexes';

/**
 * `listWrittenRecords` in every shape the app asks for, with Watch's indexes
 * and without them: the indexes may only change how rows are found.
 */
const DIDS = ['did:plc:alice', 'did:plc:bob', 'did:plc:carol', 'did:plc:hidden'];
const HIDDEN = DIDS[3];
/** What a record's `text` can be; only the first three count as written. */
const TEXTS: unknown[] = [
	'Loved it',
	'  padded  ',
	'\u00a0x\u3000',
	'',
	'   ',
	' \n\t\u00a0\u2003\u3000\ufeff',
	null,
	undefined
];
const WRITTEN_KINDS = 3;
const REVIEWS = 120;
let dir: string;
let db: Database;
let handle: ReturnType<typeof createHandler>;
let captured: { sql: string; bindings: unknown[] }[] = [];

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

const uri = (i: number) =>
	`at://${DIDS[i % DIDS.length]}/social.popfeed.feed.review/r${String(i).padStart(3, '0')}`;
/** Hidden by a moderator: one record, and one record at an older `cid` only. */
const HIDDEN_RECORD = uri(8);
const HIDDEN_OLD_CID = uri(16);

beforeAll(async () => {
	dir = mkdtempSync(path.join(tmpdir(), 'watch-written-records-'));
	db = createSqliteDatabase(path.join(dir, 'db.sqlite'));
	const contrail = new Contrail({ ...config, lexicons });
	await contrail.init(db);
	await applyWatchIndexes(db);
	handle = createHandler(contrail, { lexicons });
	const insert = db.prepare(
		`INSERT INTO ${recordsTableName('review')} (uri, did, rkey, cid, record, time_us, indexed_at, count_like)
		 VALUES (?, ?, ?, 'cid', ?, ?, 0, ?)`
	);
	for (let i = 0; i < REVIEWS; i++) {
		const text = TEXTS[i % TEXTS.length];
		await insert
			.bind(
				uri(i),
				DIDS[i % DIDS.length],
				`r${String(i).padStart(3, '0')}`,
				JSON.stringify({
					creativeWorkType: i % 5 === 0 ? 'tv_show' : 'movie',
					// Three titles; the same id is both a film and a show.
					// A few ids are numbers, which the string filter never matches.
					identifiers: { tmdbId: i % 11 === 10 ? 1 + (i % 3) : String(1 + (i % 3)) },
					title: `Film ${i}`,
					createdAt: '2026-11-01T12:00:00.000Z',
					...(text === undefined ? {} : { text })
				}),
				// Runs of equal times, so pages break inside a tie.
				Math.floor(i / 6),
				// Few distinct like counts, so that order ties too.
				i % 7 === 0 ? 0 : i % 4
			)
			.run();
	}
	const hide = db.prepare(
		`INSERT INTO moderation_hidden (subject, kind, cid, exp) VALUES (?, 'action', ?, ?)`
	);
	await hide.bind(HIDDEN, '', null).run();
	await hide.bind(HIDDEN_RECORD, '', null).run();
	await hide.bind(HIDDEN_OLD_CID, 'older-cid', null).run();
	// An expired action hides nothing.
	await hide.bind(uri(24), '', 1).run();
	await db.prepare('ANALYZE').run();
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Page = { records: { uri: string; did: string; time_us: number }[]; cursor?: string };

async function written(params: Record<string, string>, database = db) {
	const query = new URLSearchParams({ order: 'desc', ...params });
	const response = await handle(
		new Request(`https://atmo.watch/xrpc/watch.atmo.review.listWrittenRecords?${query}`),
		database
	);
	expect(response.status).toBe(200);
	return (await response.json()) as Page;
}

/** Every page of a listing, `limit` at a time. */
async function allPages(params: Record<string, string>, limit: number) {
	const uris: string[] = [];
	let cursor: string | undefined;
	let pages = 0;
	do {
		const page = await written({ ...params, limit: String(limit), ...(cursor ? { cursor } : {}) });
		expect(page.records.length).toBeLessThanOrEqual(limit);
		uris.push(...page.records.map((record) => record.uri));
		cursor = page.cursor;
		pages++;
	} while (cursor && pages < 200);
	expect(cursor).toBeUndefined();
	return uris;
}

const FILM = { identifiersTmdbId: '1', creativeWorkType: 'movie' };
const SHAPES: Record<string, Record<string, string>> = {
	'recent feed': {},
	'recent feed, oldest first': { order: 'asc' },
	'title, newest': FILM,
	'title, most liked': { ...FILM, sort: 'likesCount', likesCountMin: '1' },
	'title, most liked without a minimum': { ...FILM, sort: 'likesCount' },
	'title, least liked first': { ...FILM, sort: 'likesCount', order: 'asc' },
	'show with the same id': { identifiersTmdbId: '1', creativeWorkType: 'tv_show' },
	'title id alone': { identifiersTmdbId: '2' },
	'kind alone': { creativeWorkType: 'tv_show' },
	'title nobody reviewed': { identifiersTmdbId: '999', creativeWorkType: 'movie' },
	'one person': { actor: DIDS[0] },
	'one person and title': { actor: DIDS[1], ...FILM },
	'hidden person': { actor: HIDDEN }
};

/** The page statement of one request, and its query plan. */
async function pagePlan(params: Record<string, string>) {
	captured = [];
	await written(params, recording(db));
	const statement = captured.find(({ sql }) => sql.includes('FROM records_review r'))!;
	const plan = await db
		.prepare(`EXPLAIN QUERY PLAN ${statement.sql}`)
		.bind(...statement.bindings)
		.all<{ detail: string }>();
	return plan.results.map((row) => row.detail).join('\n');
}

describe('listWrittenRecords', () => {
	it('lists only visible reviews with text, newest first with uri breaking ties', async () => {
		const expected = Array.from({ length: REVIEWS }, (_, i) => i)
			.filter(
				(i) =>
					i % TEXTS.length < WRITTEN_KINDS &&
					DIDS[i % DIDS.length] !== HIDDEN &&
					uri(i) !== HIDDEN_RECORD
			)
			.sort((a, b) => Math.floor(b / 6) - Math.floor(a / 6) || (uri(a) < uri(b) ? -1 : 1))
			.map(uri);
		expect(expected).toContain(HIDDEN_OLD_CID);
		expect(expected).toContain(uri(24));
		expect(await allPages({}, 200)).toEqual(expected);
	});

	it('pages every shape without repeats or gaps, the same with and without the indexes', async () => {
		const run = async () => {
			const out: Record<string, string[]> = {};
			for (const [name, params] of Object.entries(SHAPES)) {
				const whole = await allPages(params, 200);
				for (const limit of [3, 7]) {
					expect(await allPages(params, limit), `${name}, ${limit} per page`).toEqual(whole);
				}
				expect(new Set(whole).size, name).toBe(whole.length);
				out[name] = whole;
			}
			return out;
		};
		const indexed = await run();
		expect(indexed['title, newest'].length).toBeGreaterThan(5);
		expect(indexed['title, most liked'].length).toBeGreaterThan(5);
		expect(indexed['title nobody reviewed']).toEqual([]);
		expect(indexed['hidden person']).toEqual([]);

		await dropWatchIndexes(db);
		try {
			expect(await run()).toEqual(indexed);
		} finally {
			await applyWatchIndexes(db);
		}
	}, 60_000);

	it('reads the feed in order from the written index and leaves a title on its own index', async () => {
		const first = await written({ limit: '5' });
		expect(await pagePlan({ limit: '5' })).toMatch(
			/SCAN r USING INDEX idx_watch_review_written_time/
		);
		const feed = await pagePlan({ limit: '5', cursor: first.cursor! });
		expect(feed).toMatch(/SEARCH r USING INDEX idx_watch_review_written_time \(time_us<\?\)/);

		const title = await pagePlan({ ...FILM, limit: '5' });
		// The feed index must not pull a title's listing away from the title index.
		const TITLE_INDEX = /SEARCH r USING INDEX idx_review_identifiers_tmdbId_time_uri \(<expr>=\?/;
		expect(title).toMatch(TITLE_INDEX);
		const liked = await pagePlan({ ...FILM, limit: '5', sort: 'likesCount', likesCountMin: '1' });
		// Most liked goes through one of Contrail's indexes, as before this index
		// existed: its like-count index on this small table, the title index on
		// the seeded benchmark.
		expect(liked).toMatch(/SEARCH r USING INDEX idx_review_/);
		const person = await pagePlan({ actor: DIDS[0], limit: '5' });
		expect(person).toMatch(/SEARCH r USING INDEX idx_watch_review_did_written \(did=\?\)/);
		for (const plan of [title, liked, person]) expect(plan).not.toMatch(/written_time/);
		for (const plan of [feed, title, person]) expect(plan).not.toMatch(/TEMP B-TREE/);
	});

	it('gives the same pages before and after the feed index is added to a version 1 database', async () => {
		const names = async () =>
			(
				await db
					.prepare(
						`SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_watch_%' ORDER BY name`
					)
					.all<{ name: string }>()
			).results.map((row) => row.name);
		const all = await names();
		const added = all.filter((name) => name.startsWith('idx_watch_review_written_'));
		expect(added).toEqual(['idx_watch_review_written_time']);
		const before = await allPages(FILM, 5);

		// As the version 1 Worker leaves it; `index-rollout.test.ts` covers the rollout.
		for (const name of added) await db.prepare(`DROP INDEX ${name}`).run();
		await db.prepare('DELETE FROM _contrail_meta WHERE key = ?').bind(INDEX_META_KEY).run();
		expect(await allPages(FILM, 5)).toEqual(before);

		await applyWatchIndexes(db);
		expect(await names()).toEqual(all);
		expect(all).toHaveLength(watchIndexStatements(db).length);
		expect(await allPages(FILM, 5)).toEqual(before);
	});
});
