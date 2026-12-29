import { readFileSync } from 'node:fs';
import type { Client } from '@atcute/client';
import { describe, expect, it, vi } from 'vitest';
import { did, WatchRepo } from '$lib/testing/watch-repo';
import { LIST_COLLECTION, LIST_ITEM_COLLECTION, REVIEW_COLLECTION } from '$lib/server/log-records';
import { filmKey, readLetterboxdExport } from './export';
import { loadExistingState, retryAfterSeconds, writeImportBatch } from './import.server';
import { exportFilms, planImport, type ImportListEntry, type ImportReview } from './plan';
import { importRkey } from './keys';

const mocks = vi.hoisted(() => ({
	notify: vi.fn(async () => ({ ok: true })),
	metadata: vi.fn(async () => ({ title: 'Movie', genres: [], backdrop: null }))
}));
vi.mock('$lib/contrail-client.server', () => ({ contrail: { post: mocks.notify } }));
vi.mock('$lib/tmdb.server', () => ({ getReviewRecordMetadata: mocks.metadata }));
const listUri = `at://${did}/${LIST_COLLECTION}/3kwatched`;
const date = '2024-01-01';
const review: ImportReview = {
	kind: 'review',
	title: 'Movie',
	tmdbId: 1,
	date,
	isRevisit: false,
	text: 'Original',
	rating: 7,
	tags: []
};
const list = { name: 'Comfort', date };
const entry: ImportListEntry = {
	kind: 'listItem',
	list,
	tmdbId: 1,
	title: 'Film',
	note: 'my note',
	date
};

function setup() {
	const repo = new WatchRepo();
	repo.get.mockImplementation((method, options) => {
		if (method !== 'com.atproto.repo.getRecord') return repo.page(method, options);
		const { collection, rkey } = options.params as { collection: string; rkey: string };
		const row = repo.rows.get(`at://${did}/${collection}/${rkey}`);
		return row
			? { ok: true, data: structuredClone(row) }
			: { ok: false, status: 400, data: { error: 'RecordNotFound' } };
	});
	const client = repo as unknown as Client;
	const preview = () => loadExistingState(client, did);
	return { repo, client, preview };
}

async function fixture() {
	const data = await readLetterboxdExport(
		readFileSync(new URL('./fixtures/letterboxd-export.zip', import.meta.url))
	);
	const matches = Object.fromEntries(
		exportFilms(data).map((film, index) => [filmKey(film), { tmdbId: index + 1, title: film.name }])
	);
	const { client, repo, preview } = setup();
	async function plan() {
		const state = await preview();
		return { head: state.head, ...planImport(data, matches, state) };
	}
	return { client, repo, plan };
}

describe('one-way import from current PDS records', () => {
	it('skips a second import, preserves edits, and restores only missing entries after an explicit rerun', async () => {
		const { client, repo, plan } = await fixture();
		repo.size = 2;
		const first = await plan();
		await writeImportBatch(client, did, first.items, first.head);
		expect((await plan()).items).toEqual([]);
		const [edited, removed] = repo.all(REVIEW_COLLECTION);
		edited.value.text = 'my edit';
		edited.value.rating = 1;
		edited.value.facets = [{ extra: true }];
		repo.rows.delete(removed.uri);
		repo.seed('other', {});
		const again = await plan();
		expect(again.items.map(importRkey)).toEqual([removed.uri.split('/').pop()]);
		await writeImportBatch(client, did, again.items, again.head);
		expect(repo.rows.get(edited.uri)?.value).toMatchObject({
			text: 'my edit',
			rating: 1,
			facets: [{ extra: true }]
		});
		expect((await plan()).items).toEqual([]);
	});

	it('replans after a lost response and finishes an interrupted ordered list without dangling items', async () => {
		const { client, repo, plan } = await fixture();
		const first = await plan();
		const split = first.items.findIndex((item) => item.kind === 'list' && !item.list.listType) + 2;
		repo.post.mockImplementationOnce((...args) => {
			repo.apply(...args);
			throw new Error('lost');
		});
		await expect(
			writeImportBatch(client, did, first.items.slice(0, split), first.head)
		).rejects.toThrow('lost');
		const parent = repo.all(LIST_COLLECTION).find((row) => row.value.name === 'Comfort films')!;
		expect(parent.value.itemOrder).toHaveLength(1);
		parent.value.name = 'Renamed';
		parent.value.description = 'mine';
		parent.value.extension = { mine: true };
		const order = ['at://other/x/mine', ...(parent.value.itemOrder as string[])];
		parent.value.itemOrder = order;
		repo.seed('other', {});
		await expect(
			writeImportBatch(client, did, first.items.slice(0, split), first.head)
		).rejects.toMatchObject({ status: 409 });
		const next = await plan();
		expect(next.items.length).toBe(first.items.length - split);
		await writeImportBatch(client, did, next.items, next.head);
		const value = repo.rows.get(parent.uri)!.value;
		expect(value).toMatchObject({
			name: 'Renamed',
			description: 'mine',
			extension: { mine: true }
		});
		expect(value.itemOrder).toEqual([
			...order,
			...next.items.map((item) => `at://${did}/${LIST_ITEM_COLLECTION}/${importRkey(item)}`)
		]);
		expect((await plan()).items).toEqual([]);
	});

	it.each([{}, { itemOrder: [] }])(
		'keeps an existing list with films but no order unchanged: %o',
		async (fields) => {
			const { repo, client, plan } = await fixture();
			const parent = repo.seed(LIST_COLLECTION, {
				name: 'Comfort films',
				ordered: true,
				...fields
			});
			repo.seed(LIST_ITEM_COLLECTION, {
				listUri: parent.uri,
				creativeWorkType: 'movie',
				identifiers: { tmdbId: '900' }
			});
			const before = structuredClone(parent);
			const first = await plan();
			await writeImportBatch(client, did, first.items, first.head);
			expect(repo.rows.get(parent.uri)).toEqual(before);
			expect(
				repo.all(LIST_ITEM_COLLECTION).filter((row) => row.value.listUri === parent.uri).length
			).toBeGreaterThan(1);
		}
	);

	it('orders a new list even when the list alone ends a batch', async () => {
		const { repo, client, plan } = await fixture();
		const first = await plan();
		const split = first.items.findIndex((item) => item.kind === 'list' && !item.list.listType) + 1;
		const { head } = await writeImportBatch(client, did, first.items.slice(0, split), first.head);
		const rest = first.items.slice(split);
		await writeImportBatch(client, did, rest, head);
		const parent = repo.all(LIST_COLLECTION).find((row) => row.value.name === 'Comfort films')!;
		expect(parent.value.itemOrder).toEqual(
			rest.map((item) => `at://${did}/${LIST_ITEM_COLLECTION}/${importRkey(item)}`)
		);
	});

	it('restores a missing named list without rewriting its surviving items', async () => {
		const { repo, client, plan } = await fixture();
		const first = await plan();
		await writeImportBatch(client, did, first.items, first.head);
		const parent = repo.all(LIST_COLLECTION).find((row) => row.value.name === 'Comfort films')!;
		repo.rows.delete(parent.uri);
		repo.seed('other', {});
		const before = structuredClone(repo.all(LIST_ITEM_COLLECTION));
		const second = await plan();
		expect(second.items).toMatchObject([{ kind: 'list', list: { name: 'Comfort films' } }]);
		expect(second.lists).toMatchObject([{ name: 'Comfort films', added: 0 }]);
		await writeImportBatch(client, did, second.items, second.head);
		expect(repo.rows.has(parent.uri)).toBe(true);
		expect(repo.all(LIST_ITEM_COLLECTION)).toEqual(before);
		expect((await plan()).items).toEqual([]);
	});

	it('keeps unrated repeat watches as dated diary entries, not a single marker', async () => {
		const { repo, client, preview } = setup();
		const log = { kind: 'watched' as const, diary: true as const, tmdbId: 1, title: 'Movie', date };
		await writeImportBatch(
			client,
			did,
			[log, { ...log, occurrence: 1 }, { ...log, date: '2024-01-02' }],
			repo.head
		);
		expect((await preview()).unrated).toEqual(['1|2024-01-01', '1|2024-01-01', '1|2024-01-02']);
		expect(repo.all(LIST_COLLECTION)).toHaveLength(1);
	});

	it('reimports a deleted list item without duplicating its still-present order slot', async () => {
		const { repo, plan, client } = await fixture();
		const first = await plan();
		await writeImportBatch(client, did, first.items, first.head);
		const parent = repo.all(LIST_COLLECTION).find((row) => row.value.name === 'Comfort films')!;
		const [uri] = parent.value.itemOrder as string[];
		repo.rows.delete(uri);
		repo.seed('other', {});
		const second = await plan();
		expect(second.items).toMatchObject([{ kind: 'listItem' }]);
		await writeImportBatch(client, did, second.items, second.head);
		expect(repo.rows.has(uri)).toBe(true);
		expect(repo.rows.get(parent.uri)!.value.itemOrder).toEqual(parent.value.itemOrder);
	});

	it('requires a new preview if a successful response omits the next revision', async () => {
		const { repo, client, preview } = setup();
		repo.post.mockImplementationOnce((...args) => {
			repo.apply(...args);
			return { ok: true, data: {} };
		});
		await expect(writeImportBatch(client, did, [review], repo.head)).rejects.toThrow('confirm');
		expect((await preview()).rkeys).toContain(importRkey(review));
		expect(repo.post).toHaveBeenCalledOnce();
	});

	it('uses the previous batch revision and creates a supporting list only once', async () => {
		const { repo, client } = setup();
		const item = { kind: 'watchlist' as const, date, title: 'Movie', tmdbId: 1 };
		const first = await writeImportBatch(client, did, [item], repo.head);
		expect(first.head).toBe(repo.head);
		await writeImportBatch(client, did, [{ ...item, tmdbId: 2 }], first.head!);
		expect(repo.all(LIST_COLLECTION)).toHaveLength(1);
		expect(repo.all(LIST_ITEM_COLLECTION)).toHaveLength(2);
		expect(mocks.notify).toHaveBeenCalled();
	});

	it('stops both stale previews and a change after the last read', async () => {
		const { repo, client, preview } = setup();
		const { head } = await preview();
		repo.seed(REVIEW_COLLECTION, {
			createdAt: date,
			creativeWorkType: 'movie',
			identifiers: { tmdbId: '1' }
		});
		await expect(writeImportBatch(client, did, [review], head)).rejects.toMatchObject({
			status: 409
		});
		expect(repo.post).not.toHaveBeenCalled();
		repo.post.mockImplementationOnce((...args) => {
			repo.seed('other', {});
			return repo.apply(...args);
		});
		await expect(writeImportBatch(client, did, [review], repo.head)).rejects.toMatchObject({
			status: 409
		});
		expect(repo.all(REVIEW_COLLECTION)).toHaveLength(1);
	});

	it('lets only one of two tabs commit against a shared preview', async () => {
		const { repo, client } = setup();
		const send = () => writeImportBatch(client, did, [review], repo.head);
		const results = await Promise.allSettled([send(), send()]);
		expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
		expect(repo.all(REVIEW_COLLECTION)).toHaveLength(1);
	});

	it('rejects a failed or inconsistent preview instead of assuming an empty library', async () => {
		const { repo, preview } = setup();
		repo.get
			.mockReturnValueOnce({ ok: true, data: { cid: repo.head } })
			.mockReturnValueOnce({ ok: false, status: 503 });
		await expect(preview()).rejects.toMatchObject({ status: 503 });
		repo.get.mockImplementationOnce(() => {
			const cid = repo.head;
			repo.seed('other', {});
			return { ok: true, data: { cid } };
		});
		await expect(preview()).rejects.toMatchObject({ status: 409 });
		expect(repo.post).not.toHaveBeenCalled();
	});

	it('propagates read rate limits during preview and supporting list lookup', async () => {
		const { repo, client, preview } = setup();
		for (const run of [
			preview,
			() =>
				writeImportBatch(
					client,
					did,
					[{ kind: 'liked', title: 'Movie', tmdbId: 1, date }],
					repo.head
				)
		]) {
			repo.get.mockReturnValueOnce({ ok: true, data: { cid: repo.head } }).mockReturnValueOnce({
				ok: false,
				status: 429,
				headers: new Headers({ 'retry-after': '7' })
			});
			await expect(run()).rejects.toMatchObject({ status: 429, retryAfter: 7 });
		}
		expect(repo.post).not.toHaveBeenCalled();
	});

	it('accepts explicit RecordNotFound on 404, never an unnamed 404', async () => {
		const { repo, client } = setup();
		for (const data of [{}, { error: 'RecordNotFound' }]) {
			repo.get
				.mockReturnValueOnce({ ok: true, data: { cid: repo.head } })
				.mockReturnValueOnce({ ok: false, status: 404, data });
			const result = writeImportBatch(client, did, [review], repo.head);
			if (data.error) await expect(result).resolves.toMatchObject({ written: 1 });
			else await expect(result).rejects.toMatchObject({ status: 404 });
		}
		expect(repo.post).toHaveBeenCalledOnce();
	});

	it('does not overwrite occupied keys or treat a failed lookup as absence', async () => {
		const { repo, client } = setup();
		repo.get
			.mockReturnValueOnce({ ok: true, data: { cid: repo.head } })
			.mockReturnValueOnce({ ok: false, status: 503 });
		await expect(writeImportBatch(client, did, [review], repo.head)).rejects.toMatchObject({
			status: 503
		});
		expect(repo.post).not.toHaveBeenCalled();
		await writeImportBatch(client, did, [review], repo.head);
		await expect(
			writeImportBatch(client, did, [{ ...review, text: 'overwrite' }], repo.head)
		).rejects.toMatchObject({ status: 409 });
		expect(repo.post).toHaveBeenCalledOnce();
	});

	it('refuses a missing or foreign list', async () => {
		const { repo, client } = setup();
		await expect(writeImportBatch(client, did, [entry], repo.head)).rejects.toMatchObject({
			status: 409
		});
		await expect(
			writeImportBatch(
				client,
				did,
				[{ ...entry, list: { ...list, uri: `at://did:plc:other/${LIST_COLLECTION}/3k` } }],
				repo.head
			)
		).rejects.toMatchObject({ status: 403 });
		expect(repo.post).not.toHaveBeenCalled();
	});

	it('handles explicit 429s without advancing the head', async () => {
		const { repo, client } = setup();
		const head = repo.head;
		repo.post.mockReturnValueOnce({
			ok: false,
			status: 429,
			data: { error: 'RateLimitExceeded' },
			headers: new Headers({ 'retry-after': '3' })
		});
		await expect(writeImportBatch(client, did, [review], head)).rejects.toMatchObject({
			retryAfter: 3
		});
		expect(await writeImportBatch(client, did, [review], head)).toMatchObject({ written: 1 });
	});
});

function fakeClient({ records }: { records: Record<string, unknown[]> }) {
	const { repo, client } = setup();
	repo.get.mockImplementation((method, options) =>
		method === 'com.atproto.repo.listRecords'
			? { ok: true, data: { records: records[options.params.collection!] ?? [] } }
			: repo.page(method, options)
	);
	return { client };
}
describe('loadExistingState', () => {
	it('collects movie reviews by date and items in watched lists and watchlists', async () => {
		const watchlistUri = `at://${did}/social.popfeed.feed.list/3kwatchlist`;
		const { client } = fakeClient({
			records: {
				'social.popfeed.feed.review': [
					{
						uri: 'at://r/1',
						cid: 'c',
						value: {
							creativeWorkType: 'movie',
							identifiers: { tmdbId: '603' },
							createdAt: '2024-02-10T21:15:00.000Z'
						}
					},
					{
						uri: 'at://r/2',
						cid: 'c',
						value: {
							creativeWorkType: 'tv_show',
							identifiers: { tmdbId: '1' },
							createdAt: '2024-02-10T00:00:00.000Z'
						}
					}
				],
				'social.popfeed.feed.list': [
					{
						uri: listUri,
						cid: 'c',
						value: { $type: 'social.popfeed.feed.list', name: 'Seen', listType: 'watched' }
					},
					{
						uri: watchlistUri,
						cid: 'c',
						value: { $type: 'social.popfeed.feed.list', name: 'Later', listType: 'movie_watchlist' }
					}
				],
				'social.popfeed.feed.listItem': [
					{
						uri: 'at://i/1',
						cid: 'c',
						value: { listUri, creativeWorkType: 'movie', identifiers: { tmdbId: '129' } }
					},
					{
						uri: 'at://i/2',
						cid: 'c',
						value: {
							listUri: watchlistUri,
							creativeWorkType: 'movie',
							identifiers: { tmdbId: '346' }
						}
					},
					{
						uri: 'at://i/3',
						cid: 'c',
						value: {
							listUri: 'at://other',
							creativeWorkType: 'movie',
							identifiers: { tmdbId: '7' }
						}
					}
				]
			}
		});
		expect(await loadExistingState(client, did)).toMatchObject({
			// Shows are told apart from movies with the same TMDB id.
			reviews: ['603|2024-02-10', 'tv_show:1|2024-02-10'],
			watched: ['129'],
			watchlist: ['346'],
			liked: [],
			lists: []
		});
	});

	it('collects liked films, the favourites and untyped lists with their items', async () => {
		const liked = `at://${did}/social.popfeed.feed.list/3kliked`;
		const named = `at://${did}/social.popfeed.feed.list/3knamed`;
		const favorites = `at://${did}/social.popfeed.feed.list/3kfav`;
		const list = (uri: string, value: Record<string, unknown>) => ({
			uri,
			cid: 'c',
			value: { $type: 'social.popfeed.feed.list', ...value }
		});
		const entry = (uri: string, listUri: string, tmdbId: string) => ({
			uri,
			cid: 'c',
			value: { listUri, creativeWorkType: 'movie', identifiers: { tmdbId } }
		});
		const { client } = fakeClient({
			records: {
				'social.popfeed.feed.list': [
					list(liked, { name: 'Liked', listType: 'liked' }),
					list(named, { name: 'Comfort films', itemOrder: ['at://i/2'] }),
					list(favorites, { name: 'Favorites', listType: 'favorites' })
				],
				'social.popfeed.feed.listItem': [
					entry('at://i/1', liked, '603'),
					entry('at://i/2', named, '129'),
					entry('at://i/3', favorites, '346')
				]
			}
		});
		const state = await loadExistingState(client, did);
		expect(state.liked).toEqual(['603']);
		expect(state.lists).toEqual([
			{
				uri: named,
				name: 'Comfort films',
				itemOrder: ['at://i/2'],
				items: { '129': 'at://i/2' }
			},
			{ uri: favorites, name: 'Favorites', listType: 'favorites', items: { '346': 'at://i/3' } }
		]);
	});
});

describe('loadExistingState favourites', () => {
	it('uses only the newest favorites list and counts shows in it', async () => {
		const older = `at://${did}/social.popfeed.feed.list/3kaaa`;
		const newer = `at://${did}/social.popfeed.feed.list/3kzzz`;
		const fav = (uri: string) => ({
			uri,
			cid: 'c',
			value: { $type: 'social.popfeed.feed.list', name: 'Favorites', listType: 'favorites' }
		});
		const { client } = fakeClient({
			records: {
				'social.popfeed.feed.list': [fav(older), fav(newer)],
				'social.popfeed.feed.listItem': [
					{
						uri: 'at://i/1',
						cid: 'c',
						value: { listUri: older, creativeWorkType: 'movie', identifiers: { tmdbId: '1' } }
					},
					{
						uri: 'at://i/2',
						cid: 'c',
						value: { listUri: newer, creativeWorkType: 'tv_show', identifiers: { tmdbId: '2' } }
					}
				]
			}
		});
		const state = await loadExistingState(client, did);
		expect(state.lists).toEqual([
			{ uri: newer, name: 'Favorites', listType: 'favorites', items: { 'tv_show:2': 'at://i/2' } }
		]);
	});
});

describe('retryAfterSeconds', () => {
	it('reads Retry-After seconds, RateLimit-Reset epochs, and falls back to a minute', () => {
		expect(retryAfterSeconds(new Headers({ 'retry-after': '5' }))).toBe(5);
		expect(
			retryAfterSeconds(new Headers({ 'ratelimit-reset': '1700000030' }), 1_700_000_000_000)
		).toBe(30);
		expect(retryAfterSeconds(new Headers())).toBe(60);
	});
});
