import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recordsTableName, type Database } from '@atmo-dev/contrail';
import { diaryResponse } from './diary';
import { ratingSummaryResponse, summarizeRatings, topRatedResponse } from './ratings';

let sqlite: DatabaseSync;
let db: Database;
let sequence = 0;

const NOW = Date.parse('2026-12-07T15:00:00.000Z');

beforeEach(() => {
	sqlite = new DatabaseSync(':memory:');
	sequence = 0;
	const statement = (sql: string, bindings: unknown[] = []) => ({
		bind: (...next: unknown[]) => statement(sql, next),
		all: async () => ({
			results: sqlite.prepare(sql).all(...(bindings as (string | number)[]))
		}),
		first: async () => sqlite.prepare(sql).get(...(bindings as (string | number)[]))
	});
	db = { prepare: (sql: string) => statement(sql) } as unknown as Database;
	sqlite.exec(
		`CREATE TABLE moderation_hidden (subject TEXT NOT NULL, kind TEXT NOT NULL, cid TEXT NOT NULL DEFAULT '', starts_at INTEGER, exp INTEGER)`
	);
	for (const collection of ['review', 'list', 'listItem']) {
		sqlite.exec(
			`CREATE TABLE ${recordsTableName(collection)} (uri TEXT PRIMARY KEY, did TEXT, rkey TEXT, cid TEXT, record TEXT, time_us INTEGER)`
		);
	}
});

afterEach(() => sqlite.close());

function insert(collection: string, did: string, value: Record<string, unknown>, uri?: string) {
	const rkey = `k${String(++sequence).padStart(4, '0')}`;
	const createdAt = (value.createdAt ?? value.addedAt) as string | undefined;
	const time = Math.min(createdAt ? Date.parse(createdAt) : NOW, NOW) * 1000;
	const recordUri = uri ?? `at://${did}/${collection}/${rkey}`;
	sqlite
		.prepare(`INSERT INTO ${recordsTableName(collection)} VALUES (?, ?, ?, 'cid', ?, ?)`)
		.run(recordUri, did, rkey, JSON.stringify(value), time);
	return recordUri;
}

function review(did: string, tmdbId: string, rating: number, createdAt: string, extra = {}) {
	return insert('review', did, {
		creativeWorkType: 'movie',
		identifiers: { tmdbId },
		title: `Title ${tmdbId}`,
		rating,
		createdAt,
		...extra
	});
}

async function summary(tmdbId = '1') {
	const response = await ratingSummaryResponse(
		db,
		new URLSearchParams({ creativeWorkType: 'movie', tmdbId })
	);
	return response.json();
}

describe('rating summary', () => {
	it('counts each person once with their latest rated log', async () => {
		review('did:plc:a', '1', 4, '2025-01-01T12:00:00.000Z');
		review('did:plc:a', '1', 10, '2026-06-01T12:00:00.000Z', { isRevisit: true });
		review('did:plc:b', '1', 6, '2026-01-01T12:00:00.000Z');
		expect(await summary()).toEqual({
			count: 2,
			score: '8',
			histogram: [0, 0, 0, 0, 0, 1, 0, 0, 0, 1]
		});
	});

	it('ignores rating 0 (written review without a rating) and keeps the earlier rating', async () => {
		review('did:plc:a', '1', 8, '2025-01-01T12:00:00.000Z');
		review('did:plc:a', '1', 0, '2026-01-01T12:00:00.000Z', { text: 'still great' });
		review('did:plc:b', '1', 0, '2026-01-01T12:00:00.000Z', { text: 'no stars' });
		expect(await summary()).toEqual({
			count: 1,
			score: '8',
			histogram: [0, 0, 0, 0, 0, 0, 0, 1, 0, 0]
		});
	});

	it('orders by watched date, not by when it was indexed', async () => {
		// Imported later, but watched earlier.
		review('did:plc:a', '1', 9, '2026-05-01T12:00:00.000Z');
		review('did:plc:a', '1', 3, '2020-05-01T12:00:00.000Z');
		expect(await summary()).toEqual({
			count: 1,
			score: '9',
			histogram: [0, 0, 0, 0, 0, 0, 0, 0, 1, 0]
		});
	});
});

describe('rating histogram', () => {
	it('buckets half stars from 1 to 10 and averages the same people', async () => {
		review('did:plc:a', '1', 1, '2026-01-01T12:00:00.000Z');
		review('did:plc:b', '1', 7, '2026-01-01T12:00:00.000Z');
		review('did:plc:c', '1', 7, '2026-01-01T12:00:00.000Z');
		review('did:plc:d', '1', 10, '2026-01-01T12:00:00.000Z');
		review('did:plc:e', '2', 3, '2026-01-01T12:00:00.000Z');
		expect(await summary()).toEqual({
			count: 4,
			score: '6.25',
			histogram: [1, 0, 0, 0, 0, 0, 2, 0, 0, 1]
		});
	});

	it('has no histogram without ratings', async () => {
		review('did:plc:a', '1', 0, '2026-01-01T12:00:00.000Z', { text: 'no stars' });
		expect(await summary()).toEqual({ count: 0 });
	});

	it('skips out-of-range buckets in the summary helper', () => {
		expect(
			summarizeRatings([
				{ bucket: 0, rating_count: 3, rating_sum: 0 },
				{ bucket: 4, rating_count: 2, rating_sum: 8 }
			])
		).toEqual({ count: 2, score: '4', histogram: [0, 0, 0, 2, 0, 0, 0, 0, 0, 0] });
	});
});

describe('top rated', () => {
	it('does not let rewatches double-count', async () => {
		const recent = new Date(NOW - 2 * 86_400_000).toISOString();
		const older = new Date(NOW - 5 * 86_400_000).toISOString();
		for (let index = 0; index < 4; index++) review('did:plc:fan', '1', 10, recent);
		review('did:plc:a', '2', 8, recent);
		review('did:plc:b', '2', 8, older);
		const body = (await (await topRatedResponse(db, NOW)).json()) as {
			items: { tmdbId: number; weightedScore: string }[];
		};
		const one = body.items.find((item: { tmdbId: number }) => item.tmdbId === 1);
		const two = body.items.find((item: { tmdbId: number }) => item.tmdbId === 2);
		expect(one).toMatchObject({ count: 1, score: '10' });
		expect(two).toMatchObject({ count: 2, score: '8' });
		// Four rewatches at 10 would weigh (40 + 15) / 7; one person counts once.
		expect(Number(one?.weightedScore)).toBe(6.25);
	});

	it('leaves out unrated logs and backdated logs', async () => {
		review('did:plc:a', '3', 0, new Date(NOW - 86_400_000).toISOString(), { text: 'hm' });
		review('did:plc:a', '4', 10, '2020-01-01T12:00:00.000Z');
		const body = (await (await topRatedResponse(db, NOW)).json()) as {
			items: { tmdbId: number; weightedScore: string }[];
		};
		expect(body.items).toEqual([]);
	});
});

describe('diary', () => {
	const did = 'did:plc:diary';

	function watchedList(name = 'Watched Movies', listType: string | undefined = 'watched') {
		return insert('list', did, { name, ...(listType ? { listType } : {}), createdAt: '2020' });
	}

	function watchedItem(
		listUri: string,
		tmdbId: string,
		completedAt: string,
		addedAt = '2026-12-01T08:00:00.000Z'
	) {
		return insert('listItem', did, {
			listUri,
			creativeWorkType: 'movie',
			identifiers: { tmdbId },
			title: `Title ${tmdbId}`,
			addedAt,
			completedAt
		});
	}

	async function page(params: Record<string, string> = {}) {
		const response = await diaryResponse(db, new URLSearchParams({ actor: did, ...params }));
		return response.json() as Promise<{
			entries: { uri: string; kind: string; watchedAt: string; rewatch?: boolean }[];
			cursor?: string;
		}>;
	}

	it('ignores hidden lists, items and reviews, including when inferring rewatches', async () => {
		const list = watchedList();
		const parent = watchedList();
		watchedItem(parent, '2', '2026-03-01T12:00:00.000Z');
		const hidden = watchedItem(list, '1', '2026-01-01T12:00:00.000Z');
		const log = review(did, '1', 9, '2026-02-01T12:00:00.000Z');
		const shown = watchedItem(list, '1', '2026-03-01T12:00:00.000Z');
		for (const subject of [parent, hidden, log])
			sqlite
				.prepare("INSERT INTO moderation_hidden (subject, kind) VALUES (?, 'takedown')")
				.run(subject);
		expect((await page()).entries).toEqual([
			expect.objectContaining({ uri: shown, rewatch: false })
		]);
	});

	it('merges reviews and unrated watched items newest first', async () => {
		const list = watchedList();
		const first = review(did, '1', 8, '2026-03-01T12:00:00.000Z');
		const rewatch = review(did, '1', 9, '2026-05-01T12:00:00.000Z', { isRevisit: true });
		const unrated = watchedItem(list, '2', '2026-04-01T12:00:00.000Z');
		review('did:plc:other', '1', 5, '2026-06-01T12:00:00.000Z');

		const second = watchedItem(list, '2', '2026-04-20T12:00:00.000Z');
		const { entries } = await page();
		expect(entries.find((entry) => entry.uri === second)).toMatchObject({ rewatch: true });
		expect(entries.find((entry) => entry.uri === unrated)).toMatchObject({ rewatch: false });
		expect(
			entries.filter((entry) => entry.uri !== second).map((entry) => [entry.uri, entry.kind])
		).toEqual([
			[rewatch, 'review'],
			[unrated, 'watched'],
			[first, 'review']
		]);
		expect(entries[0].watchedAt).toBe('2026-05-01T12:00:00.000Z');
	});

	it('hides a watched item that duplicates a review on the same day', async () => {
		const list = watchedList('Watched Movies', undefined);
		review(did, '1', 8, '2026-03-01T09:00:00.000Z');
		watchedItem(list, '1', '2026-03-01T12:00:00.000Z');
		const kept = watchedItem(list, '1', '2026-02-01T12:00:00.000Z');
		const { entries } = await page();
		expect(entries).toHaveLength(2);
		expect(entries[1].uri).toBe(kept);
	});

	it('hides plain watched markers once the title has a review', async () => {
		const list = watchedList();
		review(did, '1', 8, '2025-03-01T12:00:00.000Z');
		// Older versions marked the title watched whenever it was rated.
		watchedItem(list, '1', '2026-04-02T10:00:00.000Z', '2026-04-02T10:00:00.000Z');
		const marker = watchedItem(list, '2', '2026-04-03T10:00:00.000Z', '2026-04-03T10:00:00.000Z');
		const { entries } = await page();
		expect(entries.map((entry) => entry.uri)).toEqual([marker, expect.any(String)]);
		expect(entries[1].kind).toBe('review');
	});

	it('ignores items from other lists', async () => {
		const list = insert('list', did, { name: 'Faves', listType: 'favorites', createdAt: '2020' });
		watchedItem(list, '1', '2026-03-01T12:00:00.000Z');
		expect((await page()).entries).toEqual([]);
	});

	it('pages with a stable cursor', async () => {
		for (let day = 1; day <= 5; day++) {
			review(did, String(day), 6, `2026-01-0${day}T12:00:00.000Z`);
		}
		review(did, '9', 6, '2026-01-03T12:00:00.000Z');
		const seen: string[] = [];
		let cursor: string | undefined;
		do {
			const next = await page({ limit: '2', ...(cursor ? { cursor } : {}) });
			seen.push(...next.entries.map((entry) => entry.uri));
			cursor = next.cursor;
		} while (cursor);
		expect(seen).toHaveLength(6);
		expect(new Set(seen).size).toBe(6);
	});

	it('rejects bad input', async () => {
		expect((await diaryResponse(db, new URLSearchParams({ actor: 'alice.test' }))).status).toBe(
			400
		);
		expect((await page({ cursor: 'nope' })) as unknown).toMatchObject({ error: 'InvalidRequest' });
	});
});
