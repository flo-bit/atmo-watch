import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ResourceUri } from '@atcute/lexicons';
import { Contrail, createIngestEvent, ingestRecords, type Database } from '@atmo-dev/contrail';
import { createHandler } from '@atmo-dev/contrail/server';
import { createSqliteDatabase } from '@atmo-dev/contrail/sqlite';
import { config } from '$lib/contrail.config';
import { applyWatchIndexes } from '$lib/server/contrail/indexes';
import { withOwnListItems } from '$lib/server/contrail/list-owner';
import { lexicons } from '../../lexicons/generated';

// The app's reads go to a real index, through the same guard as in production.
const index = vi.hoisted(() => ({
	handle: undefined as ((request: Request) => Promise<Response>) | undefined
}));
vi.mock('$lib/contrail-client.server', async () => {
	const { Client } = await import('@atcute/client');
	return {
		contrail: new Client({
			handler: (pathname, init) => {
				requests.push(pathname);
				return index.handle!(new Request(new URL(pathname, 'https://atmo.watch'), init));
			}
		}),
		getProjection: async () => ({ db: measured(), config })
	};
});
vi.mock('$lib/tmdb-posters.server', () => ({ fillMissingPosters: async () => {} }));

import {
	getActorLists,
	getListItems,
	getMediaListPage,
	getProfileMediaLists,
	listItemToMedia,
	orderListItems
} from './lists.server';
import { getProfileFavorites } from './profile.server';

const ALICE = 'did:plc:alice';
const MALLORY = 'did:plc:mallory';
const LIST = 'social.popfeed.feed.list';
const ITEM = 'social.popfeed.feed.listItem';
const FAVORITES = `at://${ALICE}/${LIST}/favs`;
const BEST = `at://${ALICE}/${LIST}/best`;
const LATER = `at://${ALICE}/${LIST}/later`;
const author = { did: ALICE, handle: 'alice.test' };

const contrail = new Contrail({ ...config, lexicons });
let dir: string;
let db: Database;
let time = 0;
const requests: string[] = [];
let backfillChecks = 0;
const reads: { sql: string; bindings: unknown[]; rows: number }[] = [];
function measured() {
	return {
		...db,
		prepare(sql: string) {
			if (sql.includes('FROM backfills')) backfillChecks++;
			const statement = db.prepare(sql);
			if (!sql.includes('records_listItem')) return statement;
			return {
				...statement,
				bind(...bindings: unknown[]) {
					const bound = statement.bind(...bindings);
					return {
						...bound,
						async all() {
							const result = await bound.all();
							reads.push({ sql, bindings, rows: result.results.length });
							return result;
						}
					};
				}
			};
		}
	};
}

function event(did: string, collection: string, rkey: string, value: Record<string, unknown>) {
	return createIngestEvent({
		did,
		collection,
		rkey,
		operation: 'create',
		cid: `bafy${rkey}`,
		value: { $type: collection, ...value },
		timeUs: ++time
	});
}

function list(rkey: string, name: string, listType?: string) {
	return event(ALICE, LIST, rkey, {
		name,
		...(listType ? { listType } : {}),
		createdAt: '2026-01-01T00:00:00.000Z'
	});
}

/** `day` orders a list without `itemOrder`: the newest `addedAt` comes first. */
function item(did: string, rkey: string, listUri: string, tmdbId: number, day: number, extra = {}) {
	return event(did, ITEM, rkey, {
		listUri,
		creativeWorkType: 'movie',
		identifiers: { tmdbId: String(tmdbId) },
		title: `Film ${tmdbId}`,
		posterUrl: `https://image.tmdb.org/t/p/w500/${tmdbId}.jpg`,
		addedAt: new Date(Date.UTC(2026, 0, day)).toISOString(),
		...extra
	});
}

const flood = (listUri: string, count: number, from: number) =>
	Array.from({ length: count }, (_, n) =>
		item(MALLORY, `${listUri.slice(-4)}${n}`, listUri, from + n, 100 + n)
	);

beforeAll(async () => {
	vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No network in tests')));
	dir = mkdtempSync(path.join(tmpdir(), 'watch-lists-'));
	db = createSqliteDatabase(path.join(dir, 'db.sqlite'));
	await contrail.init(db);
	await applyWatchIndexes(db);
	const handle = createHandler(contrail, { lexicons });
	index.handle = (request) => withOwnListItems(request, db, (request) => handle(request, db));
	for (const did of [ALICE, MALLORY]) {
		for (const collection of [LIST, ITEM]) {
			await db
				.prepare('INSERT INTO backfills (did, collection, completed) VALUES (?, ?, 1)')
				.bind(did, collection)
				.run();
		}
	}

	await ingestRecords(
		db,
		[
			list('favs', 'Favorites', 'favorites'),
			list('best', 'Best of 2025'),
			list('later', 'Later'),
			// Alice's favourites, newest first: 1, 2, 2 again (her own duplicate), 3, 4.
			item(ALICE, 'f1', FAVORITES, 1, 50),
			item(ALICE, 'f2', FAVORITES, 2, 40),
			item(ALICE, 'f2again', FAVORITES, 2, 35),
			item(ALICE, 'f3', FAVORITES, 3, 30),
			item(ALICE, 'f4', FAVORITES, 4, 20),
			...[5, 6, 7].map((n) => item(ALICE, `b${n}`, BEST, n, n)),
			// Mallory's item asks to come first, with a picture from Mallory's repository.
			item(MALLORY, 'first', FAVORITES, 666, 1, {
				position: -1,
				poster: { $type: 'blob', ref: { $link: 'bafkreimallory' }, mimeType: 'image/jpeg', size: 1 }
			}),
			// A copy of Alice's first, and many newer items to crowd hers out.
			item(MALLORY, 'copy', FAVORITES, 1, 60),
			...flood(FAVORITES, 60, 1000),
			...flood(BEST, 30, 2000),
			...flood(LATER, 5, 3000)
		],
		contrail.config
	);
});

afterAll(() => {
	vi.unstubAllGlobals();
	rmSync(dir, { recursive: true, force: true });
});

const ids = (items: { tmdbId: number }[]) => items.map((item) => item.tmdbId);

it('pages at the source, preserving all owner counts, media order and previews even on deep pages', async () => {
	const owner = 'did:plc:carol';
	const uri = `at://${owner}/${LIST}/big` as ResourceUri;
	const key = (n: number) => `at://${owner}/${ITEM}/big${n}`;
	const itemOrder = [key(3), key(60), key(1), key(400), key(3), key(61)];
	const records = Array.from({ length: 427 }, (_, n) =>
		item(owner, `big${n}`, uri, n + 1, (n % 15) + 1, {
			title: 'Same title',
			...(n % 3 === 0 ? { position: n % 5 } : {}),
			...(n === 60 ? { creativeWorkType: 'book' } : {}),
			...(n === 100 ? { identifiers: { tmdbId: '4x' } } : {}),
			...(n === 200 ? { identifiers: { tmdbId: '0' } } : {}),
			...(n === 300 ? { identifiers: { tmdbId: '001' } } : {})
		})
	);
	await db
		.prepare('INSERT INTO backfills (did, collection, completed) VALUES (?, ?, 1)')
		.bind(owner, ITEM)
		.run();
	await ingestRecords(
		db,
		[
			event(owner, LIST, 'big', { name: 'Big', itemOrder, createdAt: '2026-01-01T00:00:00.000Z' }),
			...records,
			item(MALLORY, 'intruder', uri, 666, 200)
		],
		contrail.config
	);
	await db.prepare('UPDATE records_listItem SET time_us = 1 WHERE did = ?').bind(owner).run();
	await db
		.prepare(`INSERT INTO moderation_hidden (subject, kind, cid) VALUES (?, 'action', '')`)
		.bind(key(400))
		.run();
	const full = await getListItems(uri);
	expect(full).toHaveLength(426);
	const expected = orderListItems(full, itemOrder)
		.map(listItemToMedia)
		.filter((m) => !!m);
	expect(expected).toHaveLength(423);
	for (const page of [1, 2, 7, 8, 9999]) {
		requests.length = reads.length = 0;
		const result = await getMediaListPage({
			uri,
			author: { did: owner, handle: 'carol.test' },
			page
		});
		expect(requests.filter((request) => request.includes('listItem.listRecords'))).toHaveLength(0);
		expect(reads).toHaveLength(1);
		expect(reads[0].rows).toBeLessThanOrEqual(70);
		const currentPage = Math.min(page, 8);
		expect(result).toMatchObject({
			currentPage,
			totalPages: 8,
			list: { cid: 'bafybig', itemCount: 426, previewItems: expected.slice(0, 10) }
		});
		expect(result?.items).toEqual(expected.slice((currentPage - 1) * 60, currentPage * 60));
	}
	const [{ sql, bindings }] = reads;
	const plan = await db
		.prepare(`EXPLAIN QUERY PLAN ${sql}`)
		.bind(...bindings)
		.all<{ detail: string }>();
	expect(plan.results.map((row) => row.detail).join('\n')).toMatch(
		/SEARCH li USING (COVERING )?INDEX idx_watch_listItem_did_media/
	);
});

it('checks owner backfill before paging, but never for hidden accounts', async () => {
	backfillChecks = 0;
	const params = { uri: BEST as ResourceUri, author, page: 1 };
	expect((await getMediaListPage(params))?.items).toHaveLength(3);
	expect(backfillChecks).toBe(1);
	await db
		.prepare(`INSERT INTO moderation_hidden (subject, kind, cid) VALUES (?, 'action', '')`)
		.bind(ALICE)
		.run();
	try {
		expect(await getMediaListPage(params)).toBeNull();
		expect(backfillChecks).toBe(1);
	} finally {
		await db.prepare('DELETE FROM moderation_hidden WHERE subject = ?').bind(ALICE).run();
	}
});

it('can skip preview hydration when only list counts and favorites are needed', async () => {
	requests.length = 0;
	const records = await getActorLists(ALICE, { previews: false });
	expect(requests[0]).not.toContain('hydrateItems');
	expect(records.map((record) => record.itemsCount)).toEqual([3, 5]);
	expect(records.every((record) => record.items === undefined)).toBe(true);
	expect(ids(await getProfileFavorites(records))).toEqual([1, 2, 3, 4]);
});

it('returns no data for a hidden or missing list', async () => {
	await db
		.prepare(`INSERT INTO moderation_hidden (subject, kind, cid) VALUES (?, 'action', '')`)
		.bind(BEST)
		.run();
	try {
		for (const uri of [BEST, `${BEST}x`]) {
			expect(await getMediaListPage({ uri: uri as ResourceUri, author, page: 1 })).toBeNull();
		}
	} finally {
		await db.prepare('DELETE FROM moderation_hidden WHERE subject = ?').bind(BEST).run();
	}
});

describe("other accounts' list items", () => {
	it('stay out of the favourite four, which show each title once', async () => {
		const favorites = await getProfileFavorites(await getActorLists(ALICE));
		expect(ids(favorites)).toEqual([1, 2, 3, 4]);
		expect(new Set(favorites.map((item) => `${item.creativeWorkType}:${item.tmdbId}`)).size).toBe(
			4
		);
		expect(JSON.stringify(favorites)).not.toContain(MALLORY);
	});

	it('stay out of list cards, their counts and previews', async () => {
		const lists = await getProfileMediaLists(author);
		// "Later" has only Mallory's items: no list with items.
		expect(lists.map((list) => list.uri)).toEqual([BEST, FAVORITES]);
		const best = lists[0];
		expect(best.itemCount).toBe(3);
		expect(ids(best.previewItems)).toEqual([7, 6, 5]);
		const favorites = lists[1];
		expect(favorites.itemCount).toBe(5);
		expect(ids(favorites.previewItems)).toEqual([1, 2, 2, 3, 4]);
	});

	it("stay out of the list's own page", async () => {
		const page = await getMediaListPage({ uri: BEST as ResourceUri, author, page: 1 });
		expect(page?.list.itemCount).toBe(3);
		expect(ids(page?.items ?? [])).toEqual([7, 6, 5]);
		expect(page?.totalPages).toBe(1);

		const later = await getMediaListPage({ uri: LATER as ResourceUri, author, page: 1 });
		expect(later?.list.itemCount).toBe(0);
		expect(later?.items).toEqual([]);
	});
});
