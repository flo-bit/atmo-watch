import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Contrail, createIngestEvent, ingestRecords, type Database } from '@atmo-dev/contrail';
import { createHandler } from '@atmo-dev/contrail/server';
import { createSqliteDatabase } from '@atmo-dev/contrail/sqlite';
import { config } from '$lib/contrail.config';
import { lexicons } from '../../../../lexicons/generated';
import { applyWatchIndexes } from './indexes';
import { uriOwner, withOwnListItems, type FormattedRecord } from './list-owner';

const ALICE = 'did:plc:alice';
const BOB = 'did:plc:bob';
const MALLORY = 'did:plc:mallory';
const CAROL = 'did:plc:carol';
const LIST = 'social.popfeed.feed.list';
const ITEM = 'social.popfeed.feed.listItem';
const FAVORITES = `at://${ALICE}/${LIST}/favs`;
/** Alice's list that only Mallory wrote items into. */
const EMPTY = `at://${ALICE}/${LIST}/empty`;
const BOB_FAVORITES = `at://${BOB}/${LIST}/favs`;
/** Bob's list whose items were backfilled together: one `time_us` for all. */
const BACKFILLED = `at://${BOB}/${LIST}/backfilled`;
const CAROL_LIST = `at://${CAROL}/${LIST}/seen`;

let dir: string;
let db: Database;
let handle: ReturnType<typeof createHandler>;
let time = 0;
const captured: { sql: string; bindings: unknown[] }[] = [];

function event(
	did: string,
	collection: string,
	rkey: string,
	value: Record<string, unknown>,
	timeUs = ++time
) {
	return createIngestEvent({
		did,
		collection,
		rkey,
		operation: 'create',
		cid: `bafy${rkey}`,
		value: { $type: collection, ...value },
		timeUs
	});
}

function list(did: string, rkey: string, name: string, listType?: string) {
	return event(did, LIST, rkey, {
		name,
		...(listType ? { listType } : {}),
		createdAt: '2026-01-01T00:00:00.000Z'
	});
}

function item(did: string, rkey: string, listUri: string, tmdbId: number, extra = {}) {
	return event(did, ITEM, rkey, {
		listUri,
		creativeWorkType: 'movie',
		identifiers: { tmdbId: String(tmdbId) },
		title: `Film ${tmdbId}`,
		addedAt: '2026-01-01T00:00:00.000Z',
		...extra
	});
}

beforeAll(async () => {
	// No backfills or identity lookups over the network.
	vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No network in tests')));
	dir = mkdtempSync(path.join(tmpdir(), 'watch-list-owner-'));
	db = createSqliteDatabase(path.join(dir, 'db.sqlite'));
	const contrail = new Contrail({ ...config, lexicons });
	await contrail.init(db);
	await applyWatchIndexes(db);
	handle = createHandler(contrail, { lexicons });
	for (const did of [ALICE, BOB, CAROL, MALLORY]) {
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
			list(ALICE, 'favs', 'Favorites', 'favorites'),
			list(ALICE, 'empty', 'Later'),
			list(BOB, 'favs', 'Favorites', 'favorites'),
			list(BOB, 'backfilled', 'Seen'),
			list(CAROL, 'seen', 'Seen'),
			...Array.from({ length: 12 }, (_, n) =>
				item(CAROL, `c${n}`, CAROL_LIST, 100 + n, {
					labels: { $type: 'com.atproto.label.defs#selfLabels', values: [{ val: 'spoiler' }] }
				})
			),
			// Out of key order, with one time: only their keys can order them.
			...['3maaaaaaaaaa2', '3mcccccccccc2', '3mbbbbbbbbbb2'].map((rkey, n) =>
				event(
					BOB,
					ITEM,
					rkey,
					{
						listUri: BACKFILLED,
						creativeWorkType: 'movie',
						identifiers: { tmdbId: String(n + 1) },
						addedAt: '2026-01-01T00:00:00.000Z'
					},
					500
				)
			),
			// Alice's four, oldest first.
			...[1, 2, 3, 4].map((n) => item(ALICE, `a${n}`, FAVORITES, n)),
			...[5, 6, 7].map((n) => item(BOB, `b${n}`, BOB_FAVORITES, n)),
			// Mallory's item asks to come first, with a picture from Mallory's repository.
			item(MALLORY, 'first', FAVORITES, 666, {
				position: -1,
				poster: { $type: 'blob', ref: { $link: 'bafkreimallory' }, mimeType: 'image/jpeg', size: 1 }
			}),
			// A copy of one of Alice's titles.
			item(MALLORY, 'copy', FAVORITES, 1),
			// Many newer items, to crowd Alice's out of every page.
			...Array.from({ length: 60 }, (_, n) => item(MALLORY, `flood${n}`, FAVORITES, 1000 + n)),
			...Array.from({ length: 30 }, (_, n) => item(MALLORY, `bob${n}`, BOB_FAVORITES, 2000 + n)),
			item(MALLORY, 'empty', EMPTY, 3000)
		],
		contrail.config
	);
});

afterAll(() => {
	vi.unstubAllGlobals();
	rmSync(dir, { recursive: true, force: true });
});

type Body = { records: FormattedRecord[] };

async function get(
	method: string,
	params: Record<string, string>,
	database = db
): Promise<{ status: number; body: Body & FormattedRecord }> {
	const request = new Request(`https://atmo.watch/xrpc/${method}?${new URLSearchParams(params)}`);
	const response = await withOwnListItems(request, database, (request) =>
		handle(request, database)
	);
	return { status: response.status, body: await response.json() };
}

const dids = (records: FormattedRecord[] | undefined) => [
	...new Set((records ?? []).map((record) => record.did))
];
const tmdbIds = (records: FormattedRecord[] | undefined) =>
	(records ?? []).map(
		(record) => (record.value as { identifiers: { tmdbId: string } }).identifiers.tmdbId
	);

describe('a list read through Contrail', () => {
	it("holds only its owner's items and counts", async () => {
		const { body } = await get('watch.atmo.list.listRecords', {
			actor: ALICE,
			hydrateItems: '10',
			itemsCountMin: '1'
		});
		// Alice's other list has only Mallory's item, so it is not a list with items.
		expect(body.records.map((record) => record.uri)).toEqual([FAVORITES]);
		const [favorites] = body.records;
		expect(favorites.itemsCount).toBe(4);
		expect(dids(favorites.items as FormattedRecord[])).toEqual([ALICE]);
		// Newest first, as Contrail hydrates; Mallory's 62 newer items don't crowd them out.
		expect(tmdbIds(favorites.items as FormattedRecord[])).toEqual(['4', '3', '2', '1']);
		expect((favorites.items as FormattedRecord[])[0]).toMatchObject({
			uri: `at://${ALICE}/${ITEM}/a4`,
			cid: 'bafya4',
			collection: ITEM,
			rkey: 'a4'
		});
	});

	it("is Contrail's answer where only the owner wrote items", async () => {
		const params = new URLSearchParams({ actor: CAROL, hydrateItems: '10', profiles: 'true' });
		const url = `https://atmo.watch/xrpc/watch.atmo.list.listRecords?${params}`;
		const direct = await (await handle(new Request(url), db)).json();
		const { body } = await get('watch.atmo.list.listRecords', Object.fromEntries(params));
		expect(body.records[0].itemsCount).toBe(12);
		expect(body.records[0].items).toHaveLength(10);
		expect((body.records[0].items as FormattedRecord[])[0].selfLabels).toEqual([
			{ val: 'spoiler' }
		]);
		expect(body).toEqual(direct);
	});

	it("drops other accounts' items that crowded the owner's out", async () => {
		const params = new URLSearchParams({ actor: BOB, hydrateItems: '10' });
		const url = `https://atmo.watch/xrpc/watch.atmo.list.listRecords?${params}`;
		const direct = (await (await handle(new Request(url), db)).json()) as Body;
		const { body } = await get('watch.atmo.list.listRecords', Object.fromEntries(params));
		const favorites = (page: Body) => page.records.find((record) => record.uri === BOB_FAVORITES)!;
		// Contrail's 10 newest are all Mallory's, and it counts them.
		expect(dids(favorites(direct).items as FormattedRecord[])).toEqual([MALLORY]);
		expect(favorites(direct).itemsCount).toBe(33);
		expect(tmdbIds(favorites(body).items as FormattedRecord[])).toEqual(['7', '6', '5']);
		expect(favorites(body).itemsCount).toBe(3);
		// The rest of the answer is Contrail's.
		const rest = (record: FormattedRecord) => {
			const copy = { ...record };
			delete copy.items;
			delete copy.itemsCount;
			return copy;
		};
		expect(body.records.map(rest)).toEqual(direct.records.map(rest));
	});

	it('leaves out the count and items of a list without own items', async () => {
		const { body } = await get('watch.atmo.list.listRecords', { actor: ALICE, hydrateItems: '5' });
		const empty = body.records.find((record) => record.uri === EMPTY)!;
		expect(empty).toBeDefined();
		expect(empty).not.toHaveProperty('itemsCount');
		expect(empty).not.toHaveProperty('items');
	});

	it('hydrates each list of many people up to the limit, with their own items', async () => {
		const { body } = await get('watch.atmo.list.listRecords', {
			listType: 'favorites',
			hydrateItems: '2',
			profiles: 'true'
		});
		const byUri = new Map(body.records.map((record) => [record.uri, record]));
		expect(tmdbIds(byUri.get(FAVORITES)?.items as FormattedRecord[])).toEqual(['4', '3']);
		expect(tmdbIds(byUri.get(BOB_FAVORITES)?.items as FormattedRecord[])).toEqual(['7', '6']);
		expect(byUri.get(BOB_FAVORITES)?.itemsCount).toBe(3);
		// No profile of Mallory comes with them either.
		const profiles = (body as { profiles?: { did: string }[] }).profiles ?? [];
		expect(profiles.some((profile) => profile.did === MALLORY)).toBe(false);
	});

	it('puts the newest record first among items backfilled together', async () => {
		const { body } = await get('watch.atmo.list.getRecord', { uri: BACKFILLED, hydrateItems: '2' });
		expect(body.itemsCount).toBe(3);
		expect((body.items as FormattedRecord[]).map((record) => record.rkey)).toEqual([
			'3mcccccccccc2',
			'3mbbbbbbbbbb2'
		]);
	});

	it('does the same for one list', async () => {
		const { body } = await get('watch.atmo.list.getRecord', { uri: FAVORITES, hydrateItems: '50' });
		expect(body.uri).toBe(FAVORITES);
		expect(body.itemsCount).toBe(4);
		expect(tmdbIds(body.items as FormattedRecord[])).toEqual(['4', '3', '2', '1']);

		const empty = await get('watch.atmo.list.getRecord', { uri: EMPTY });
		expect(empty.body).not.toHaveProperty('itemsCount');
		expect((await get('watch.atmo.list.getRecord', { uri: `${EMPTY}x` })).status).toBe(404);
	});

	it('counts only visible items, as Contrail does', async () => {
		await db
			.prepare(`INSERT INTO moderation_hidden (subject, kind, cid) VALUES (?, 'action', '')`)
			.bind(`at://${ALICE}/${ITEM}/a2`)
			.run();
		try {
			const { body } = await get('watch.atmo.list.getRecord', {
				uri: FAVORITES,
				hydrateItems: '5'
			});
			expect(body.itemsCount).toBe(3);
			expect(tmdbIds(body.items as FormattedRecord[])).toEqual(['4', '3', '1']);
		} finally {
			await db.prepare('DELETE FROM moderation_hidden').run();
		}
	});

	it('reads the owner items through the per-person media index', async () => {
		captured.length = 0;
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
		await withOwnListItems(
			new Request(
				`https://atmo.watch/xrpc/watch.atmo.list.listRecords?actor=${ALICE}&hydrateItems=10`
			),
			recording,
			(request) => handle(request, db)
		);
		const statement = captured.find(({ sql }) => sql.includes('json_each'))!;
		const plan = await db
			.prepare(`EXPLAIN QUERY PLAN ${statement.sql}`)
			.bind(...statement.bindings)
			.all<{ detail: string }>();
		const details = plan.results.map((row) => row.detail).join('\n');
		// Node's SQLite treats the expression index as covering; D1's (3.47) does not.
		expect(details).toMatch(/SEARCH li USING (COVERING )?INDEX idx_watch_listItem_did_media/);
		expect(details).not.toMatch(/SCAN li\b/);
	});
});

describe("a list's items read through Contrail", () => {
	it("are only the owner's, on every page", async () => {
		const pages: FormattedRecord[] = [];
		let cursor: string | undefined;
		do {
			const { body } = await get('watch.atmo.listItem.listRecords', {
				listUri: FAVORITES,
				limit: '3',
				...(cursor ? { cursor } : {})
			});
			pages.push(...body.records);
			cursor = (body as { cursor?: string }).cursor;
		} while (cursor);
		expect(dids(pages)).toEqual([ALICE]);
		expect(tmdbIds(pages).sort()).toEqual(['1', '2', '3', '4']);
	});

	it('are the same when the owner is asked for', async () => {
		const { body } = await get('watch.atmo.listItem.listRecords', {
			listUri: FAVORITES,
			actor: ALICE,
			limit: '200'
		});
		expect(body.records).toHaveLength(4);
	});

	it('are none by anyone else', async () => {
		const { body } = await get('watch.atmo.listItem.listRecords', {
			listUri: FAVORITES,
			actor: MALLORY
		});
		expect(body.records).toEqual([]);
		const byHandle = await get('watch.atmo.listItem.listRecords', {
			listUri: `at://alice.test/${LIST}/favs`
		});
		expect(byHandle.body.records).toEqual([]);
	});

	it('only carry their list when they have the same author', async () => {
		const mallory = await get('watch.atmo.listItem.listRecords', {
			actor: MALLORY,
			hydrateList: 'true',
			limit: '200'
		});
		expect(mallory.body.records.length).toBeGreaterThan(0);
		expect(mallory.body.records.some((record) => 'list' in record)).toBe(false);

		const alice = await get('watch.atmo.listItem.listRecords', {
			actor: ALICE,
			hydrateList: 'true'
		});
		expect(alice.body.records).toHaveLength(4);
		expect(
			alice.body.records.every((record) => (record.list as { uri: string }).uri === FAVORITES)
		).toBe(true);

		const one = await get('watch.atmo.listItem.getRecord', {
			uri: `at://${MALLORY}/${ITEM}/first`,
			hydrateList: 'true'
		});
		expect(one.body.uri).toBe(`at://${MALLORY}/${ITEM}/first`);
		expect(one.body).not.toHaveProperty('list');
	});

	it('are by anyone asked for when the listUri is empty, as Contrail ignores it', async () => {
		const { body } = await get('watch.atmo.listItem.listRecords', {
			listUri: '',
			actor: MALLORY,
			limit: '5'
		});
		expect(body.records).toHaveLength(5);
		expect(dids(body.records)).toEqual([MALLORY]);
	});

	it('pass on an answer that is not a page as it came', async () => {
		const request = new Request(
			`https://atmo.watch/xrpc/watch.atmo.listItem.listRecords?listUri=${encodeURIComponent(FAVORITES)}`
		);
		const response = await withOwnListItems(request, db, async () =>
			Response.json({ error: 'Busy' }, { headers: { 'x-answer': 'contrail' } })
		);
		expect(response.headers.get('x-answer')).toBe('contrail');
		expect(await response.json()).toEqual({ error: 'Busy' });
	});

	it('are left alone where no list is asked about', async () => {
		const request = new Request(
			`https://atmo.watch/xrpc/watch.atmo.listItem.listRecords?actor=${MALLORY}&limit=5`
		);
		const next = vi.fn((request: Request) => handle(request, db));
		const response = await withOwnListItems(request, db, next);
		expect(next).toHaveBeenCalledWith(request);
		expect(((await response.json()) as { records: unknown[] }).records).toHaveLength(5);
	});
});

describe('a method name with percent-encoding', () => {
	const encoded = [
		`watch.atmo.list%2ElistRecords?actor=${ALICE}&hydrateItems=10`,
		`watch.atmo.%6Cist.listRecords?actor=${ALICE}&hydrateItems=10`,
		`watch.atmo.list.get%52ecord?uri=${encodeURIComponent(FAVORITES)}&hydrateItems=10`,
		`watch.atmo.listItem.listRecord%73?listUri=${encodeURIComponent(FAVORITES)}`
	];

	it.each(encoded)('is refused, as Contrail would answer it uncorrected: %s', async (path) => {
		const url = `https://atmo.watch/xrpc/${path}`;
		// Contrail's router decodes the path and serves the method, Mallory's items included.
		const direct = await handle(new Request(url), db);
		expect(direct.status).toBe(200);
		expect(JSON.stringify(await direct.json())).toContain(MALLORY);

		const next = vi.fn((request: Request) => handle(request, db));
		const response = await withOwnListItems(new Request(url), db, next);
		expect(response.status).toBe(400);
		expect(next).not.toHaveBeenCalled();
	});
});

describe('a HEAD request', () => {
	it('is read like a GET', async () => {
		const sent: Request[] = [];
		const next = async (request: Request) => {
			sent.push(request);
			return new Response(null, { status: 200 });
		};
		const request = new Request(
			`https://atmo.watch/xrpc/watch.atmo.listItem.listRecords?listUri=${encodeURIComponent(FAVORITES)}`,
			{ method: 'HEAD' }
		);
		const response = await withOwnListItems(request, db, next);
		expect(response.status).toBe(200);
		expect(new URL(sent[0].url).searchParams.get('actor')).toBe(ALICE);
		expect(sent[0].method).toBe('HEAD');
	});
});

describe('the config the guard relies on', () => {
	it('has no labelers and no groups of items', () => {
		// The guard hydrates items itself, without labels, as one flat array.
		expect(config.labels).toBeUndefined();
		expect(config.collections.list.relations?.items).toEqual({
			collection: 'listItem',
			field: 'listUri'
		});
	});
});

describe('uriOwner', () => {
	it('reads the DID of an at-URI', () => {
		expect(uriOwner(FAVORITES)).toBe(ALICE);
		expect(uriOwner('at://did:web:example.com%3A3000/a/b')).toBe('did:web:example.com%3A3000');
		expect(uriOwner(`at://alice.test/${LIST}/favs`)).toBeUndefined();
		expect(uriOwner(`https://${ALICE}/x`)).toBeUndefined();
	});
});
