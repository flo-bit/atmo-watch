import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	contrailPost: vi.fn(),
	authenticatedPost: vi.fn(),
	metadata: vi.fn()
}));
vi.mock('$lib/contrail-client.server', () => ({
	contrail: {
		post: mocks.contrailPost,
		authenticated: () => ({ post: mocks.authenticatedPost })
	}
}));
vi.mock('$lib/tmdb.server', () => ({
	getReviewRecordMetadata: mocks.metadata,
	findMovieByTitle: vi.fn()
}));

import type { Client } from '@atcute/client';
import { loadExistingState, retryAfterSeconds, writeImportBatch } from './import.server';
import type { ImportItem } from './plan';
import { importRkey } from './records';

const did = 'did:plc:viewer';
const listUri = `at://${did}/social.popfeed.feed.list/3kwatched`;

type Call = { method: string; input?: { writes?: { rkey: string }[] }; params?: unknown };

function fakeClient(options: {
	records?: Record<string, { uri: string; cid: string; value: unknown }[]>;
	applyWrites?: (call: Call) => { ok: boolean; status: number; data?: unknown; headers?: Headers };
	existingRkeys?: Set<string>;
}) {
	const calls: Call[] = [];
	const client = {
		get: vi.fn(async (method: string, { params }: { params: Record<string, string> }) => {
			calls.push({ method, params });
			if (method === 'com.atproto.repo.listRecords') {
				return { ok: true, data: { records: options.records?.[params.collection] ?? [] } };
			}
			if (method === 'com.atproto.repo.getRecord') {
				return options.existingRkeys?.has(params.rkey)
					? { ok: true, data: {} }
					: { ok: false, status: 400, data: { error: 'RecordNotFound' } };
			}
			throw new Error(method);
		}),
		post: vi.fn(async (method: string, { input }: { input: Call['input'] }) => {
			calls.push({ method, input });
			return options.applyWrites!({ method, input });
		})
	};
	return { client: client as unknown as Client, calls };
}

const review: ImportItem = {
	kind: 'review',
	tmdbId: 603,
	title: 'The Matrix',
	date: '2024-02-10',
	rating: 10,
	isRevisit: true,
	text: '',
	tags: []
};
const watched: ImportItem = {
	kind: 'watched',
	tmdbId: 129,
	title: 'Spirited Away',
	date: '2022-12-30'
};

beforeEach(() => {
	vi.clearAllMocks();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	mocks.metadata.mockImplementation(async (tmdbId: number) => ({
		title: `Movie ${tmdbId}`,
		genres: ['Drama'],
		backdrop: null
	}));
	mocks.contrailPost.mockResolvedValue({ ok: true, data: { indexed: 1, deleted: 0 } });
});

describe('writeImportBatch', () => {
	it('writes one applyWrites call into the existing watched list and notifies the index', async () => {
		const { client, calls } = fakeClient({
			records: {
				'social.popfeed.feed.list': [
					{
						uri: listUri,
						cid: 'c',
						value: {
							$type: 'social.popfeed.feed.list',
							name: 'Watched Movies',
							listType: 'watched'
						}
					}
				]
			},
			applyWrites: ({ input }) => ({
				ok: true,
				status: 200,
				data: {
					results: input!.writes!.map((write) => ({
						$type: 'com.atproto.repo.applyWrites#createResult',
						uri: `at://${did}/x/${write.rkey}`,
						cid: 'c'
					}))
				}
			})
		});

		const result = await writeImportBatch(client, did, [review, watched]);
		expect(result).toEqual({ written: 2, skipped: 0, failed: 0 });
		expect(mocks.authenticatedPost).not.toHaveBeenCalled(); // list reused
		const write = calls.find((call) => call.method === 'com.atproto.repo.applyWrites')!;
		const writes = write.input!.writes as unknown as {
			collection: string;
			value: Record<string, unknown>;
		}[];
		expect(writes.map((entry) => entry.collection)).toEqual([
			'social.popfeed.feed.review',
			'social.popfeed.feed.listItem'
		]);
		expect(writes[0].value).toMatchObject({
			rating: 10,
			isRevisit: true,
			createdAt: '2024-02-10T12:00:00.000Z'
		});
		expect(writes[1].value).toMatchObject({ listUri, completedAt: '2022-12-30T12:00:00.000Z' });
		expect(mocks.contrailPost).toHaveBeenCalledWith('watch.atmo.notifyOfUpdate', {
			input: { uris: expect.arrayContaining([expect.stringContaining('at://')]) }
		});
	});

	it('creates a movie watchlist when there is none', async () => {
		mocks.authenticatedPost.mockResolvedValue({
			ok: true,
			data: { uri: `at://${did}/social.popfeed.feed.list/3knew` }
		});
		const { client } = fakeClient({
			applyWrites: () => ({ ok: true, status: 200, data: { results: [] } })
		});
		await writeImportBatch(client, did, [{ ...watched, kind: 'watchlist' }]);
		expect(mocks.authenticatedPost.mock.calls[0][1].input.record).toMatchObject({
			name: 'Watchlist',
			listType: 'movie_watchlist'
		});
	});

	it('creates the Liked list for liked films', async () => {
		mocks.authenticatedPost.mockResolvedValue({
			ok: true,
			data: { uri: `at://${did}/social.popfeed.feed.list/3kliked` }
		});
		const { client, calls } = fakeClient({
			applyWrites: () => ({ ok: true, status: 200, data: { results: [] } })
		});
		await writeImportBatch(client, did, [{ ...watched, kind: 'liked' }]);
		expect(mocks.authenticatedPost.mock.calls[0][1].input.record).toMatchObject({
			name: 'Liked',
			listType: 'liked',
			ordered: false
		});
		const write = calls.find((call) => call.method === 'com.atproto.repo.applyWrites')!;
		expect((write.input!.writes as unknown as { value: object }[])[0].value).toMatchObject({
			listUri: `at://${did}/social.popfeed.feed.list/3kliked`,
			listType: 'liked'
		});
	});

	it('creates a new list and its items in the same batch', async () => {
		const list = { name: 'Comfort films', date: '2024-07-01' };
		const { client, calls } = fakeClient({
			applyWrites: () => ({ ok: true, status: 200, data: { results: [] } })
		});
		await writeImportBatch(client, did, [
			{ kind: 'list', list, description: '', tags: [], itemOrder: [129] },
			{ kind: 'listItem', list, tmdbId: 129, title: 'Spirited Away', date: list.date, note: 'x' }
		]);
		const writes = calls.find((call) => call.method === 'com.atproto.repo.applyWrites')!.input!
			.writes as unknown as { $type: string; rkey: string; value: Record<string, unknown> }[];
		expect(writes.map((write) => write.$type)).toEqual([
			'com.atproto.repo.applyWrites#create',
			'com.atproto.repo.applyWrites#create'
		]);
		const listUri = `at://${did}/social.popfeed.feed.list/${writes[0].rkey}`;
		expect(writes[1].value).toMatchObject({ listUri, description: 'x' });
		expect(writes[0].value.itemOrder).toEqual([
			`at://${did}/social.popfeed.feed.listItem/${writes[1].rkey}`
		]);
		expect(mocks.authenticatedPost).not.toHaveBeenCalled();
	});

	it('updates an existing list order and keeps its other fields', async () => {
		const uri = `at://${did}/social.popfeed.feed.list/3kcomfort`;
		const list = { name: 'Comfort films', date: '2024-07-01', uri };
		const { client, calls } = fakeClient({
			applyWrites: () => ({ ok: true, status: 200, data: { results: [] } })
		});
		(client.get as ReturnType<typeof vi.fn>).mockImplementation(async (method: string) =>
			method === 'com.atproto.repo.getRecord'
				? {
						ok: true,
						data: {
							value: {
								$type: 'social.popfeed.feed.list',
								name: 'Comfort films',
								description: 'mine',
								itemOrder: ['at://kept']
							}
						}
					}
				: { ok: true, data: { records: [] } }
		);
		await writeImportBatch(client, did, [
			{ kind: 'list', list, description: 'theirs', tags: [], itemOrder: ['at://kept', 129] }
		]);
		const [write] = calls.find((call) => call.method === 'com.atproto.repo.applyWrites')!.input!
			.writes as unknown as { $type: string; rkey: string; value: Record<string, unknown> }[];
		expect(write).toMatchObject({
			$type: 'com.atproto.repo.applyWrites#update',
			rkey: '3kcomfort',
			value: { description: 'mine', ordered: true }
		});
		expect(write.value.itemOrder).toEqual([
			'at://kept',
			expect.stringMatching(/^at:\/\/did:plc:viewer\/social\.popfeed\.feed\.listItem\//)
		]);
	});

	it("refuses to add to someone else's list", async () => {
		const { client } = fakeClient({ applyWrites: () => ({ ok: true, status: 200 }) });
		const list = {
			name: 'x',
			date: '2024-07-01',
			uri: 'at://did:plc:other/social.popfeed.feed.list/3k'
		};
		await expect(
			writeImportBatch(client, did, [
				{ kind: 'listItem', list, tmdbId: 1, title: 'x', date: list.date, note: '' }
			])
		).rejects.toMatchObject({ status: 403 });
	});

	it('reports a rate limit with the server wait time', async () => {
		const { client } = fakeClient({
			applyWrites: () => ({
				ok: false,
				status: 429,
				data: { error: 'RateLimitExceeded' },
				headers: new Headers({ 'retry-after': '42' })
			})
		});
		await expect(writeImportBatch(client, did, [review])).rejects.toMatchObject({
			status: 429,
			retryAfter: 42
		});
	});

	it('drops records that already landed and retries once', async () => {
		const second = { ...review, date: '2024-05-12' };
		const landed = new Set([importRkey(review)]);
		const attempts: number[] = [];
		const { client } = fakeClient({
			existingRkeys: landed,
			applyWrites: ({ input }) => {
				attempts.push(input!.writes!.length);
				return attempts.length === 1
					? { ok: false, status: 500, data: {} }
					: { ok: true, status: 200, data: { results: [] } };
			}
		});
		expect(await writeImportBatch(client, did, [review, second])).toMatchObject({
			written: 1,
			skipped: 1
		});
		expect(attempts).toEqual([2, 1]);
	});

	it('skips films whose metadata fails instead of failing the batch', async () => {
		mocks.metadata.mockRejectedValueOnce(new Error('tmdb down'));
		const { client } = fakeClient({
			applyWrites: () => ({ ok: true, status: 200, data: { results: [] } })
		});
		expect(await writeImportBatch(client, did, [review])).toEqual({
			written: 0,
			skipped: 0,
			failed: 1
		});
	});
});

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
		expect(await loadExistingState(client, did)).toEqual({
			reviews: ['603|2024-02-10'],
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
