import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	contrailPost: vi.fn(),
	contrailGet: vi.fn(),
	authenticatedPost: vi.fn(),
	metadata: vi.fn()
}));
vi.mock('$lib/contrail-client.server', () => ({
	contrail: {
		post: mocks.contrailPost,
		get: mocks.contrailGet,
		authenticated: () => ({ post: mocks.authenticatedPost })
	}
}));
vi.mock('$lib/tmdb.server', () => ({
	getReviewRecordMetadata: mocks.metadata,
	findMovieByTitle: vi.fn()
}));

import type { Client } from '@atcute/client';
import { testDb } from '$lib/server/og/testing';
import { d1Ledger } from './ledger.server';
import { history, head, next, revision } from './testing';
import {
	loadExistingState as load,
	retryAfterSeconds,
	writeImportBatch as write
} from './import.server';
import { reviewFingerprint } from './keys';
import type { ImportItem, ImportReview } from './plan';
import { buildImportReview, importListItemUri, importRkey } from './records';

const did = 'did:plc:viewer';
const listUri = `at://${did}/social.popfeed.feed.list/3kwatched`;

type Call = { method: string; input?: { writes?: { rkey: string }[] }; params?: unknown };

const loadExistingState = (client: Client, repo: typeof did, ledger = history()) =>
	load(client, repo, ledger);
// Supply the standard AT Protocol envelope around the scenario-specific PDS fakes.
async function writeImportBatch(
	client: Client,
	repo: typeof did,
	items: ImportItem[],
	ledger = history()
) {
	const wrapped = {
		get: (method: string, args: never) =>
			method === 'com.atproto.sync.getLatestCommit'
				? { ok: true, data: { cid: head } }
				: client.get(method as never, args),
		post: async (
			method: string,
			args: {
				input: {
					swapCommit: string;
					writes: { $type: string; collection: string; rkey: string }[];
				};
			}
		) => {
			const response = await client.post(method as never, args as never);
			if (method !== 'com.atproto.repo.applyWrites' || !response.ok) return response;
			expect(args.input.swapCommit).toBe(head);
			return {
				ok: true,
				data: {
					commit: { cid: next },
					results: args.input.writes.map(({ $type, collection, rkey }) => ({
						$type: `${$type}Result`,
						uri: `at://${repo}/${collection}/${rkey}`,
						cid: revision
					}))
				}
			};
		}
	};
	return write(wrapped as unknown as Client, repo, items, ledger);
}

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
				const record = options.records?.[params.collection]?.find((r) =>
					r.uri.endsWith(`/${params.rkey}`)
				);
				if (record) return { ok: true, data: record };
				if (['3knew', '3kliked'].includes(params.rkey))
					return {
						ok: true,
						data: {
							cid: revision,
							value: {
								$type: params.collection,
								listType: params.rkey === '3knew' ? 'movie_watchlist' : 'liked'
							}
						}
					};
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
	mocks.contrailGet.mockResolvedValue({ ok: true, data: { records: [] } });
});

/** Index contents for `watch.atmo.listItem.listRecords`, by list URI. */
function indexItems(byList: Record<string, { uri: string; tmdbId: string; type?: string }[]>) {
	mocks.contrailGet.mockImplementation(
		async (_method: string, { params }: { params: { listUri: string } }) => ({
			ok: true,
			data: {
				records: (byList[params.listUri] ?? []).map((item) => ({
					uri: item.uri,
					value: {
						creativeWorkType: item.type ?? 'movie',
						identifiers: { tmdbId: item.tmdbId }
					}
				}))
			}
		})
	);
}

/**
 * A PDS with list records (by rkey) that answers getRecord, putRecord (with
 * swapRecord) and applyWrites, and keeps the records it is given.
 */
function fakePds(options: {
	lists: Record<string, Record<string, unknown>>;
	items?: Set<string>;
	/** Changes a list right before the given putRecord attempt (1-based). */
	changeBefore?: { attempt: number; rkey: string; value: Record<string, unknown> };
}) {
	const lists = new Map(
		Object.entries(options.lists).map(([rkey, value]) => [rkey, { value, cid: revision }])
	);
	const items = options.items ?? new Set<string>();
	const puts: { rkey: string; swapRecord?: string; record: Record<string, unknown> }[] = [];
	let putAttempts = 0;
	const client = {
		get: vi.fn(async (method: string, { params }: { params: Record<string, string> }) => {
			if (method === 'com.atproto.repo.listRecords') {
				const records =
					params.collection === 'social.popfeed.feed.list'
						? [...lists].map(([rkey, { value, cid }]) => ({
								uri: `at://${did}/social.popfeed.feed.list/${rkey}`,
								cid,
								value: { $type: 'social.popfeed.feed.list', ...value }
							}))
						: [];
				return { ok: true, data: { records } };
			}
			if (params.collection === 'social.popfeed.feed.list') {
				const list = lists.get(params.rkey);
				return list
					? {
							ok: true,
							data: { cid: list.cid, value: { $type: params.collection, ...list.value } }
						}
					: { ok: false, status: 400, data: { error: 'RecordNotFound' } };
			}
			return items.has(params.rkey)
				? { ok: true, data: {} }
				: { ok: false, status: 400, data: { error: 'RecordNotFound' } };
		}),
		post: vi.fn(async (method: string, { input }: { input: Record<string, unknown> }) => {
			if (method === 'com.atproto.repo.applyWrites') {
				for (const write of input.writes as { collection: string; rkey: string }[]) {
					if (write.collection === 'social.popfeed.feed.listItem') items.add(write.rkey);
				}
				return { ok: true, data: { results: [] } };
			}
			putAttempts++;
			const change = options.changeBefore;
			if (change && change.attempt === putAttempts) {
				lists.set(change.rkey, { value: change.value, cid: next });
			}
			const put = input as (typeof puts)[number];
			puts.push(put);
			const list = lists.get(put.rkey)!;
			if (put.swapRecord !== list.cid) {
				return { ok: false, status: 400, data: { error: 'InvalidSwap' } };
			}
			lists.set(put.rkey, { value: put.record, cid: head });
			return { ok: true, data: {} };
		})
	};
	return { client: client as unknown as Client, lists, items, puts };
}

describe('lists the import adds to', () => {
	const list = (rkey: string, value: Record<string, unknown>) => ({
		uri: `at://${did}/social.popfeed.feed.list/${rkey}`,
		cid: 'c',
		value: { $type: 'social.popfeed.feed.list', ...value }
	});

	it('uses the oldest Liked list when there are two, and creates no third', async () => {
		const added: string[] = [];
		const { client } = fakeClient({
			records: {
				'social.popfeed.feed.list': [
					list('3kzzz', { name: 'Liked', listType: 'liked' }),
					list('3kaaa', { name: 'Liked', listType: 'liked' })
				]
			},
			applyWrites: ({ input }) => {
				for (const write of input!.writes as unknown as { value: { listUri: string } }[]) {
					added.push(write.value.listUri);
				}
				return { ok: true, status: 200, data: { results: [] } };
			}
		});
		await writeImportBatch(client, did, [{ ...watched, kind: 'liked' }]);
		expect(added).toEqual([`at://${did}/social.popfeed.feed.list/3kaaa`]);
		expect(mocks.authenticatedPost).not.toHaveBeenCalled();
	});

	it('reads the lists again before creating one, so a list made meanwhile is used', async () => {
		let reads = 0;
		const added: string[] = [];
		const client = {
			get: vi.fn(async (_method: string, { params }: { params: Record<string, string> }) => {
				if (params.rkey === '3kheart')
					return { ok: true, data: list('3kheart', { name: 'Liked', listType: 'liked' }) };
				if (_method === 'com.atproto.repo.getRecord')
					return { ok: false, status: 400, data: { error: 'RecordNotFound' } };
				if (params.collection !== 'social.popfeed.feed.list') {
					return { ok: true, data: { records: [] } };
				}
				reads++;
				// Made by a heart pressed in another tab after the first read.
				return {
					ok: true,
					data: {
						records: reads === 1 ? [] : [list('3kheart', { name: 'Liked', listType: 'liked' })]
					}
				};
			}),
			post: vi.fn(
				async (
					_method: string,
					{ input }: { input: { writes: { value: { listUri: string } }[] } }
				) => {
					added.push(...input.writes.map((write) => write.value.listUri));
					return { ok: true, data: { results: [] } };
				}
			)
		} as unknown as Client;
		await writeImportBatch(client, did, [{ ...watched, kind: 'liked' }]);
		expect(mocks.authenticatedPost).not.toHaveBeenCalled();
		expect(added).toEqual([`at://${did}/social.popfeed.feed.list/3kheart`]);
	});

	it('finds popfeed default lists and marks lists holding books', async () => {
		const { client } = fakeClient({
			records: {
				'social.popfeed.feed.list': [
					list('3kdef', { name: 'Comfort', listType: 'default' }),
					list('3kbook', { name: 'Reads' }),
					list('3kwl', { name: 'Later', listType: 'movie_watchlist' })
				],
				'social.popfeed.feed.listItem': [
					{
						uri: `at://${did}/social.popfeed.feed.listItem/3kb1`,
						cid: 'c',
						value: {
							listUri: `at://${did}/social.popfeed.feed.list/3kbook`,
							creativeWorkType: 'book',
							identifiers: { isbn13: '1' }
						}
					}
				]
			}
		});
		const ledger = history();
		await ledger.add(did, ['3kold']);
		const state = await loadExistingState(client, did, ledger);
		expect(state.lists).toEqual([
			expect.objectContaining({ name: 'Comfort', listType: 'default' }),
			expect.objectContaining({ name: 'Reads', otherMedia: true })
		]);
		expect(state.imported).toEqual(['3kold']);
		expect(state.rkeys).toEqual(expect.arrayContaining(['3kdef', '3kbook', '3kwl', '3kb1']));
	});

	it('remembers what a batch wrote', async () => {
		const { client } = fakeClient({
			records: {
				'social.popfeed.feed.list': [list('3kw', { name: 'Watched Movies', listType: 'watched' })]
			},
			applyWrites: () => ({ ok: true, status: 200, data: { results: [] } })
		});
		const ledger = history();
		await writeImportBatch(client, did, [review, watched], ledger);
		const receipts = await ledger.load(did);
		for (const item of [review, watched])
			expect(receipts.get(importRkey(item))?.cid).toEqual(revision);
	});
});

describe('import recovery', () => {
	it('fails closed on unavailable history, including before list creation', async () => {
		const { client } = fakeClient({ applyWrites: () => ({ ok: true, status: 200, data: {} }) });
		const ledger = d1Ledger(testDb({ schema: false }).db);
		await expect(loadExistingState(client, did, ledger)).rejects.toThrow();
		await expect(writeImportBatch(client, did, [watched], ledger)).rejects.toThrow();
		expect(mocks.authenticatedPost).not.toHaveBeenCalled();
		expect(client.post).not.toHaveBeenCalled();
	});

	it('rejects a ledger outage instead of planning with empty history', async () => {
		const { client } = fakeClient({});
		const ledger = history();
		vi.spyOn(ledger, 'load').mockRejectedValue(new Error('offline'));
		await expect(loadExistingState(client, did, ledger)).rejects.toThrow();
	});

	it('never recreates a deleted entry from an old checkpoint', async () => {
		const ledger = history();
		await ledger.add(did, [importRkey(review)]);
		const { client } = fakeClient({ applyWrites: () => ({ ok: true, status: 200, data: {} }) });
		await writeImportBatch(client, did, [review], ledger);
		expect(client.post).not.toHaveBeenCalled();
	});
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
		expect(result).toEqual({ written: 2, updated: 0, skipped: 0, failed: 0, leftOut: [] });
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

	it('adds new films to the order the list has now, with a compare-and-swap', async () => {
		const uri = `at://${did}/social.popfeed.feed.list/3kcomfort`;
		const list = { name: 'Comfort films', date: '2024-07-01', uri };
		// Planned when the order was [kept]; since then the person put `mine` first.
		const { client, lists, puts } = fakePds({
			lists: {
				'3kcomfort': {
					name: 'Comfort films',
					description: 'mine',
					ordered: true,
					itemOrder: ['at://other/x/mine', 'at://other/x/kept']
				}
			}
		});
		await writeImportBatch(client, did, [
			{
				kind: 'list',
				list,
				description: 'theirs',
				tags: [],
				itemOrder: [129, 'at://other/x/kept']
			},
			{ kind: 'listItem', list, tmdbId: 129, title: 'Spirited Away', date: list.date, note: '' }
		]);
		expect(puts).toHaveLength(1);
		expect(puts[0]).toMatchObject({ rkey: '3kcomfort', swapRecord: revision });
		expect(lists.get('3kcomfort')!.value).toEqual({
			$type: 'social.popfeed.feed.list',
			name: 'Comfort films',
			description: 'mine',
			ordered: true,
			itemOrder: [
				'at://other/x/mine',
				'at://other/x/kept',
				importListItemUri(did, { list, tmdbId: 129 })
			]
		});
	});

	it.each(['missing revision', 'changed type'])(
		'refuses stale order writes: %s',
		async (scenario) => {
			const list = { name: 'Comfort films', date: '2024-07-01', uri: listUri };
			const { client, lists, puts } = fakePds({ lists: { '3kwatched': { name: list.name } } });
			const row = lists.get('3kwatched')!;
			if (scenario === 'missing revision') row.cid = '';
			else row.value.listType = 'watched';
			await expect(
				writeImportBatch(client, did, [
					{ kind: 'list', list, description: '', tags: [], itemOrder: [129] }
				])
			).rejects.toMatchObject({ status: 409 });
			expect(puts).toEqual([]);
		}
	);

	it('reads the list again when it changed while saving', async () => {
		const uri = `at://${did}/social.popfeed.feed.list/3kcomfort`;
		const list = { name: 'Comfort films', date: '2024-07-01', uri };
		const { client, lists, puts } = fakePds({
			lists: { '3kcomfort': { name: 'Comfort films', itemOrder: ['at://other/x/a'] } },
			changeBefore: {
				attempt: 1,
				rkey: '3kcomfort',
				value: { name: 'Comfort films', itemOrder: ['at://other/x/b', 'at://other/x/a'] }
			}
		});
		await writeImportBatch(client, did, [
			{ kind: 'list', list, description: '', tags: [], itemOrder: ['at://other/x/a', 129] },
			{ kind: 'listItem', list, tmdbId: 129, title: 'Spirited Away', date: list.date, note: '' }
		]);
		expect(puts.map((put) => put.swapRecord)).toEqual([revision, next]);
		expect(lists.get('3kcomfort')!.value.itemOrder).toEqual([
			'at://other/x/b',
			'at://other/x/a',
			importListItemUri(did, { list, tmdbId: 129 })
		]);
	});

	it('leaves out the favourites when the person picked some after planning', async () => {
		const favUri = `at://${did}/social.popfeed.feed.list/3kfav`;
		const list = { name: 'Favorites', listType: 'favorites' as const, date: '2026-12-07' };
		const { client, puts } = fakePds({
			lists: { '3kfav': { name: 'Favorites', listType: 'favorites', itemOrder: [] } }
		});
		indexItems({
			[favUri]: [{ uri: `at://${did}/social.popfeed.feed.listItem/3kpick`, tmdbId: '7' }]
		});
		const writes: unknown[] = [];
		(client.post as ReturnType<typeof vi.fn>).mockImplementation(
			async (method: string, { input }: { input: { writes?: unknown[] } }) => {
				if (method === 'com.atproto.repo.applyWrites') writes.push(...input.writes!);
				return { ok: true, data: { results: [] } };
			}
		);
		const result = await writeImportBatch(client, did, [
			{ kind: 'list', list: { ...list, uri: favUri }, description: '', tags: [], itemOrder: [129] },
			{
				kind: 'listItem',
				list: { ...list, uri: favUri },
				tmdbId: 129,
				title: 'x',
				date: list.date,
				note: ''
			},
			review
		]);
		expect(writes).toHaveLength(1); // only the review
		expect(puts).toEqual([]);
		expect(result).toMatchObject({ written: 1, skipped: 2 });
	});

	it('fills an empty favourites list that someone else made', async () => {
		const favUri = `at://${did}/social.popfeed.feed.list/3kfav`;
		const list = {
			name: 'Favorites',
			listType: 'favorites' as const,
			date: '2026-12-07',
			uri: favUri
		};
		const { client, lists } = fakePds({
			lists: { '3kfav': { name: 'Favorites', listType: 'favorites' } }
		});
		await writeImportBatch(client, did, [
			{ kind: 'list', list, description: '', tags: [], itemOrder: [129, 603] },
			{ kind: 'listItem', list, tmdbId: 129, title: 'x', date: list.date, note: '' },
			{ kind: 'listItem', list, tmdbId: 603, title: 'y', date: list.date, note: '' }
		]);
		expect(lists.get('3kfav')!.value.itemOrder).toEqual([
			importListItemUri(did, { list, tmdbId: 129 }),
			importListItemUri(did, { list, tmdbId: 603 })
		]);
	});

	it('finishes an interrupted list in Letterboxd order without dangling items', async () => {
		const fresh = { name: 'Comfort films', date: '2024-07-01' };
		const rkey = importRkey({ kind: 'list', list: fresh });
		const uri = `at://${did}/social.popfeed.feed.list/${rkey}`;
		const resumed = { ...fresh, uri };
		const itemUri = (tmdbId: number) => importListItemUri(did, { list: fresh, tmdbId });
		const itemRkey = (tmdbId: number) => itemUri(tmdbId).split('/').pop()!;
		// The first run stopped after film 1. Since then the person added their
		// own film at the end; the order also names an item that is gone.
		const mine = `at://${did}/social.popfeed.feed.listItem/3kmine`;
		const stale = `at://${did}/social.popfeed.feed.listItem/3kstale`;
		const { client, lists } = fakePds({
			lists: {
				[rkey]: { name: 'Comfort films', ordered: true, itemOrder: [itemUri(1), stale, mine] }
			},
			items: new Set([itemRkey(1), '3kmine'])
		});
		indexItems({
			[uri]: [
				{ uri: itemUri(1), tmdbId: '1' },
				{ uri: mine, tmdbId: '9' }
			]
		});
		// Item keys don't depend on whether the list is new or found by URI.
		expect(importListItemUri(did, { list: resumed, tmdbId: 2 })).toBe(itemUri(2));

		// The re-run's plan, in Letterboxd order: 2 (new), 1 (exists), 3 (new).
		await writeImportBatch(client, did, [
			{ kind: 'list', list: resumed, description: '', tags: [], itemOrder: [2, itemUri(1), 3] },
			{ kind: 'listItem', list: resumed, tmdbId: 2, title: 'b', date: fresh.date, note: '' },
			{ kind: 'listItem', list: resumed, tmdbId: 3, title: 'c', date: fresh.date, note: '' }
		]);
		expect(lists.get(rkey)!.value.itemOrder).toEqual([itemUri(2), itemUri(1), itemUri(3), mine]);
	});

	it('checks replaced order entries at the PDS despite a stale positive index hit', async () => {
		const uri = `at://${did}/social.popfeed.feed.list/3kcomfort`;
		const list = { name: 'Comfort films', date: '2024-07-01', uri };
		const old = `at://${did}/social.popfeed.feed.listItem/3kold`;
		const mine = `at://${did}/social.popfeed.feed.listItem/3kmine`;
		const replacement = importListItemUri(did, { list, tmdbId: 129 });
		indexItems({
			[uri]: [
				{ uri: old, tmdbId: '4' },
				{ uri: mine, tmdbId: '5' }
			]
		});
		const { client, lists } = fakePds({
			lists: { '3kcomfort': { name: list.name, itemOrder: [old, mine] } },
			items: new Set(['3kmine', replacement.split('/').pop()!])
		});
		await writeImportBatch(client, did, [
			{
				kind: 'list',
				list,
				description: '',
				tags: [],
				itemOrder: [129, mine],
				replaced: [{ uri: old, entry: 129 }]
			}
		]);
		expect(lists.get('3kcomfort')!.value.itemOrder).toEqual([replacement, mine]);
	});

	it('drops order entries whose items were deleted', async () => {
		const uri = `at://${did}/social.popfeed.feed.list/3kcomfort`;
		const list = { name: 'Comfort films', date: '2024-07-01', uri };
		const gone = `at://${did}/social.popfeed.feed.listItem/3kgone`;
		const kept = `at://${did}/social.popfeed.feed.listItem/3kkept`;
		const { client, lists } = fakePds({
			lists: { '3kcomfort': { name: 'Comfort films', itemOrder: [gone, kept] } },
			items: new Set(['3kkept'])
		});
		await writeImportBatch(client, did, [
			{ kind: 'list', list, description: '', tags: [], itemOrder: [kept, 129] },
			{ kind: 'listItem', list, tmdbId: 129, title: 'x', date: list.date, note: '' }
		]);
		expect(lists.get('3kcomfort')!.value.itemOrder).toEqual([
			kept,
			importListItemUri(did, { list, tmdbId: 129 })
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

	it('excludes records that already landed before submitting the batch', async () => {
		const second = { ...review, date: '2024-05-12' };
		const landed = new Set([importRkey(review)]);
		const attempts: number[] = [];
		const { client } = fakeClient({
			existingRkeys: landed,
			applyWrites: ({ input }) => {
				attempts.push(input!.writes!.length);
				return { ok: true, status: 200, data: { results: [] } };
			}
		});
		expect(await writeImportBatch(client, did, [review, second])).toMatchObject({
			written: 1,
			skipped: 1
		});
		expect(attempts).toEqual([1]);
	});

	it('skips films whose metadata fails instead of failing the batch', async () => {
		mocks.metadata.mockRejectedValueOnce(new Error('tmdb down'));
		const { client } = fakeClient({
			applyWrites: () => ({ ok: true, status: 200, data: { results: [] } })
		});
		expect(await writeImportBatch(client, did, [review])).toEqual({
			written: 0,
			updated: 0,
			skipped: 0,
			leftOut: [],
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
		expect(await loadExistingState(client, did)).toMatchObject({
			// Shows are told apart from movies with the same TMDB id.
			reviews: ['603|2024-02-10', 'tv_show:1|2024-02-10'],
			watched: ['129'],
			watchlist: ['346'],
			liked: [],
			lists: [],
			imported: []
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

describe('re-runs that correct earlier imports', () => {
	type Stored = { collection: string; cid: string; value: Record<string, unknown> };
	type Call = { method: string; input: Record<string, unknown> };

	/**
	 * A PDS holding `records` by rkey. Records every write in order; `fail`
	 * makes a method answer with that status.
	 */
	function pds(
		records: Record<string, Stored>,
		lists: Record<string, unknown>[] = [],
		fail: Record<string, number> = {}
	) {
		const calls: Call[] = [];
		const client = {
			get: vi.fn(async (method: string, { params }: { params: Record<string, string> }) => {
				if (method === 'com.atproto.repo.listRecords') {
					return {
						ok: true,
						data: {
							records:
								params.collection === 'social.popfeed.feed.list'
									? lists.map((value, index) => ({
											uri: `at://${did}/social.popfeed.feed.list/3klist${index}`,
											cid: 'c',
											value: { $type: 'social.popfeed.feed.list', ...value }
										}))
									: []
						}
					};
				}
				if (params.collection === 'social.popfeed.feed.list')
					return {
						ok: true,
						data: {
							cid: revision,
							value: {
								$type: params.collection,
								listType: params.rkey === '3kshows' ? 'tv_show_watchlist' : 'watched'
							}
						}
					};
				if (fail.getRecord) return { ok: false, status: fail.getRecord, data: {} };
				const record = records[params.rkey];
				return record && record.collection === params.collection
					? { ok: true, data: { cid: record.cid, value: record.value } }
					: { ok: false, status: 400, data: { error: 'RecordNotFound' } };
			}),
			post: vi.fn(async (method: string, { input }: { input: Record<string, unknown> }) => {
				calls.push({ method, input });
				const short = method.split('.').pop()!;
				if (fail[short]) return { ok: false, status: fail[short], data: {} };
				if (method === 'com.atproto.repo.applyWrites') {
					if (Object.values(records).some((row) => row.cid === 'raced'))
						return { ok: false, status: 400, data: { error: 'InvalidSwap' } };
					for (const write of input.writes as {
						$type: string;
						collection: string;
						rkey: string;
						value: never;
					}[]) {
						if (write.$type.endsWith('#delete')) delete records[write.rkey];
						else
							records[write.rkey] = {
								collection: write.collection,
								cid: revision,
								value: write.value
							};
					}
					return { ok: true, data: { results: [] } };
				}
				const record = records[input.rkey as string];
				if (input.swapRecord !== record?.cid) {
					return { ok: false, status: 400, data: { error: 'InvalidSwap' } };
				}
				if (method === 'com.atproto.repo.deleteRecord') delete records[input.rkey as string];
				else records[input.rkey as string] = { ...record, value: input.record as never };
				return { ok: true, data: {} };
			})
		};
		return { client: client as unknown as Client, calls, records };
	}

	const ledgerWith = (keys: string[]) => {
		const ledger = history();
		const rows = keys.map((rkey) => ({
			rkey,
			collection: 'social.popfeed.feed.review',
			source: 'review:original',
			cid: 'c1'
		}));
		const ready = ledger.reserve(did, 'initial', rows).then((id) => ledger.confirm(did, id, rows));
		return {
			...ledger,
			load: async (...args: Parameters<typeof ledger.load>) => {
				await ready;
				return ledger.load(...args);
			}
		};
	};

	const wrongItem: ImportItem = {
		source: 'review:original',
		kind: 'review',
		tmdbId: 784047,
		title: "Creating The Queen's Gambit",
		date: '2020-11-11',
		rating: 9,
		isRevisit: false,
		text: 'Great',
		tags: []
	};
	const oldRkey = importRkey(wrongItem);
	/** The wrong review exactly as the earlier import wrote it. */
	const oldValue = () =>
		buildImportReview(wrongItem as ImportReview, {
			title: wrongItem.title,
			genres: ['Drama'],
			backdrop: null
		}) as unknown as Record<string, unknown>;
	const oldReview = (): Stored => ({
		collection: 'social.popfeed.feed.review',
		cid: 'c1',
		value: oldValue()
	});
	const show: ImportItem = {
		...(wrongItem as ImportReview),
		tmdbId: 87739,
		creativeWorkType: 'tv_show',
		title: "The Queen's Gambit",
		replaces: {
			collection: 'review',
			rkey: oldRkey,
			tmdbId: 784047,
			creativeWorkType: 'movie',
			fingerprint: reviewFingerprint(oldValue())
		}
	};

	it('atomically replaces a verified record under one repository CAS', async () => {
		const { client, calls, records } = pds({ [oldRkey]: oldReview() });
		const ledger = ledgerWith([oldRkey]);
		const result = await writeImportBatch(client, did, [show], ledger);
		expect(calls.map((call) => call.method)).toEqual(['com.atproto.repo.applyWrites']);
		expect((calls[0].input.writes as { value: Record<string, unknown> }[])[0].value).toMatchObject({
			creativeWorkType: 'tv_show',
			identifiers: { tmdbId: '87739' },
			rating: 9,
			text: 'Great',
			createdAt: '2020-11-11T12:00:00.000Z'
		});
		expect((calls[0].input.writes as unknown[])[1]).toEqual({
			$type: 'com.atproto.repo.applyWrites#delete',
			collection: 'social.popfeed.feed.review',
			rkey: oldRkey
		});
		expect(records[oldRkey]).toBeUndefined();
		expect(records[importRkey(show)]).toBeDefined();
		expect(result.written).toBe(1);
		expect((await ledger.load(did)).get(importRkey(show))?.cid).toBe(revision);
		expect(mocks.contrailPost).toHaveBeenCalledWith('watch.atmo.notifyOfUpdate', {
			input: { uris: expect.arrayContaining([`at://${did}/social.popfeed.feed.review/${oldRkey}`]) }
		});
	});

	it('keeps the earlier record when the new one does not land', async () => {
		const { client, records, calls } = pds({ [oldRkey]: oldReview() }, [], { applyWrites: 500 });
		await expect(writeImportBatch(client, did, [show], ledgerWith([oldRkey]))).rejects.toThrow();
		expect(records[oldRkey]).toBeDefined();
		expect(calls.some((call) => call.method === 'com.atproto.repo.deleteRecord')).toBe(false);
	});

	it('keeps the earlier record when the new film could not be loaded', async () => {
		mocks.metadata.mockRejectedValueOnce(new Error('TMDB down'));
		const { client, calls, records } = pds({ [oldRkey]: oldReview() });
		expect(await writeImportBatch(client, did, [show], ledgerWith([oldRkey]))).toMatchObject({
			written: 0,
			failed: 1
		});
		expect(calls).toEqual([]);
		expect(records[oldRkey]).toBeDefined();
	});

	it('deletes nothing the import did not write, that holds another film or was edited', async () => {
		for (const [stored, keys] of [
			[oldReview(), []],
			[{ ...oldReview(), value: { ...oldValue(), identifiers: { tmdbId: '1' } } }, [oldRkey]],
			[{ ...oldReview(), value: { ...oldValue(), text: 'my own words' } }, [oldRkey]],
			[{ ...oldReview(), value: { ...oldValue(), rating: 3 } }, [oldRkey]]
		] as [Stored, string[]][]) {
			const { client, calls, records } = pds({ [oldRkey]: stored });
			await writeImportBatch(client, did, [show], ledgerWith(keys));
			expect(calls).toEqual([]);
			expect(records[oldRkey]).toBeDefined();
		}
	});

	it('protects later enrichment and legacy keys even if the old fingerprint matches', async () => {
		for (const edit of [{ facets: [{}] }, { crossPost: 'at://elsewhere' }, { extension: 1 }, {}]) {
			const stored = { ...oldReview(), cid: 'c2', value: { ...oldValue(), ...edit } };
			const { client, records } = pds({ [oldRkey]: stored });
			const ledger = history();
			await ledger.add(did, [oldRkey]);
			await writeImportBatch(client, did, [show], ledger);
			expect(records[oldRkey]).toEqual(stored);
		}
	});

	it('keeps the record when it changes between the check and the delete', async () => {
		const { client, records } = pds({ [oldRkey]: oldReview() });
		const get = client.get as unknown as ReturnType<typeof vi.fn<(...args: never[]) => unknown>>;
		const real = get.getMockImplementation()! as (...args: unknown[]) => Promise<unknown>;
		get.mockImplementation(async (method: string, args: { params: Record<string, string> }) => {
			const result = await real(method, args);
			// Edited in another tab right after the check.
			if (args.params.rkey === oldRkey) records[oldRkey] = { ...records[oldRkey], cid: 'raced' };
			return result;
		});
		await expect(writeImportBatch(client, did, [show], ledgerWith([oldRkey]))).rejects.toThrow();
		expect(records[oldRkey]).toBeDefined();
	});

	it('stops on rate limits and server errors instead of treating the record as missing', async () => {
		for (const status of [429, 502]) {
			const { client } = pds({ [oldRkey]: oldReview() }, [], { getRecord: status });
			await expect(writeImportBatch(client, did, [show], ledgerWith([oldRkey]))).rejects.toThrow();
		}
	});

	it('sets the current rating on a review it wrote, unless it changed since', async () => {
		const item = { ...(wrongItem as ImportReview), tmdbId: 1, title: '45 Years', rating: 8 };
		const rkey = importRkey(item);
		const value = buildImportReview(item, {
			title: item.title,
			genres: [],
			backdrop: null
		}) as unknown as Record<string, unknown>;
		const update: ImportItem = {
			source: 'review:original',
			kind: 'rating',
			tmdbId: 1,
			title: '45 Years',
			date: item.date,
			rkey,
			rating: 7,
			from: 8,
			fingerprint: reviewFingerprint(value)
		};
		const stored = { collection: 'social.popfeed.feed.review', cid: 'c1', value };
		const ok = pds({ [rkey]: stored });
		expect(await writeImportBatch(ok.client, did, [update], ledgerWith([rkey]))).toMatchObject({
			written: 0,
			updated: 1
		});
		expect(ok.calls).toEqual([
			{
				method: 'com.atproto.repo.applyWrites',
				input: {
					repo: did,
					swapCommit: head,
					writes: [
						{
							$type: 'com.atproto.repo.applyWrites#update',
							collection: 'social.popfeed.feed.review',
							rkey,
							value: { ...value, rating: 7 }
						}
					]
				}
			}
		]);

		for (const [edit, keys] of [
			[{ text: 'mine' }, [rkey]],
			[{ rating: 4 }, [rkey]],
			[{}, []]
		] as [Record<string, unknown>, string[]][]) {
			const left = pds({ [rkey]: { ...stored, value: { ...value, ...edit } } });
			expect(await writeImportBatch(left.client, did, [update], ledgerWith(keys))).toMatchObject({
				updated: 0
			});
			expect(left.calls).toEqual([]);
		}
	});

	it('resumes a single committed replacement without retrying an ambiguous write', async () => {
		let attempts = 0;
		const { client, calls, records } = pds({ [oldRkey]: oldReview() });
		const post = client.post as unknown as ReturnType<typeof vi.fn<(...args: never[]) => unknown>>;
		const real = post.getMockImplementation()! as (...args: unknown[]) => Promise<unknown>;
		post.mockImplementation(async (method: string, args: { input: Record<string, unknown> }) => {
			// The first attempt lands but answers with an error.
			if (method === 'com.atproto.repo.applyWrites' && attempts++ === 0) {
				await real(method, args);
				return { ok: false, status: 500, data: {} };
			}
			return real(method, args);
		});
		const ledger = ledgerWith([oldRkey]);
		await expect(writeImportBatch(client, did, [show], ledger)).rejects.toThrow();
		const result = await writeImportBatch(client, did, [show], ledger);
		expect(result).toMatchObject({ written: 0, skipped: 1 });
		expect(calls.filter((call) => call.method === 'com.atproto.repo.applyWrites')).toHaveLength(1);
		expect(records[oldRkey]).toBeUndefined();
	});

	it('puts shows in the show watchlist and the watched list', async () => {
		const { client, calls } = pds({}, [
			{ name: 'Watched Movies', listType: 'watched' },
			{ name: 'Watchlist', listType: 'movie_watchlist' }
		]);
		mocks.authenticatedPost.mockResolvedValue({
			ok: true,
			data: { uri: `at://${did}/social.popfeed.feed.list/3kshows` }
		});
		await writeImportBatch(client, did, [
			{
				kind: 'watchlist',
				tmdbId: 20861,
				creativeWorkType: 'tv_show',
				title: 'Jazz',
				date: '2020-06-11'
			},
			{
				kind: 'watched',
				tmdbId: 44045,
				creativeWorkType: 'tv_show',
				title: 'Machines',
				date: '2019-03-27'
			}
		]);
		expect(mocks.authenticatedPost).toHaveBeenCalledTimes(1);
		expect(mocks.authenticatedPost.mock.calls[0][1].input.record).toMatchObject({
			name: 'Show Watchlist',
			listType: 'tv_show_watchlist'
		});
		const writes = calls[0].input.writes as { value: Record<string, unknown> }[];
		expect(writes.map((write) => [write.value.listUri, write.value.creativeWorkType])).toEqual([
			[`at://${did}/social.popfeed.feed.list/3kshows`, 'tv_show'],
			[`at://${did}/social.popfeed.feed.list/3klist0`, 'tv_show']
		]);
	});
});

describe('existingStateFrom', () => {
	it('tells shows from movies and remembers what the import wrote', async () => {
		const { existingStateFrom } = await import('./existing');
		const list = (rkey: string, value: { name: string; listType: string }) => ({
			uri: `at://${did}/social.popfeed.feed.list/${rkey}`,
			cid: 'c',
			value: { $type: 'social.popfeed.feed.list', ...value }
		});
		const lists = [
			list('3kw', { name: 'Watched Movies', listType: 'watched' }),
			list('3ks', { name: 'Show Watchlist', listType: 'tv_show_watchlist' }),
			list('3km', { name: 'Watchlist', listType: 'movie_watchlist' })
		];
		const item = (rkey: string, listRkey: string, type: string, tmdbId: string) => ({
			uri: `at://${did}/social.popfeed.feed.listItem/${rkey}`,
			cid: 'c',
			value: {
				listUri: `at://${did}/social.popfeed.feed.list/${listRkey}`,
				creativeWorkType: type,
				identifiers: { tmdbId },
				title: `T${tmdbId}`,
				addedAt: '2020-06-11T12:00:00.000Z'
			}
		});
		const state = existingStateFrom(
			did,
			{
				reviews: [
					{
						uri: `at://${did}/social.popfeed.feed.review/3kr`,
						cid: 'c',
						value: {
							creativeWorkType: 'movie',
							identifiers: { tmdbId: '1' },
							title: 'One',
							createdAt: '2018-03-28T12:00:00.000Z',
							rating: 8,
							text: 'x'
						}
					}
				],
				lists,
				items: [
					item('3ki1', '3ks', 'tv_show', '20861'),
					item('3ki2', '3km', 'movie', '16858'),
					// A show in the movie watchlist doesn't count as on the show watchlist.
					item('3ki3', '3km', 'tv_show', '5')
				]
			},
			lists.map((entry) => ({
				uri: entry.uri as never,
				name: entry.value.name,
				listType: entry.value.listType
			})),
			['3kr', '3ki1']
		);
		expect(state.watchlist).toEqual(['tv_show:20861', '16858']);
		expect(state.reviews).toEqual(['1|2018-03-28']);
		expect(state.importedRecords).toEqual([
			expect.objectContaining({
				rkey: '3kr',
				slot: 'review',
				tmdbId: '1',
				rating: 8,
				date: '2018-03-28'
			}),
			expect.objectContaining({ rkey: '3ki1', slot: 'watchlist', creativeWorkType: 'tv_show' })
		]);
	});
});
