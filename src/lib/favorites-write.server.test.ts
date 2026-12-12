import { beforeEach, describe, expect, it, vi } from 'vitest';

const DID = 'did:plc:alice';
const LIST = 'social.popfeed.feed.list';
const ITEM = 'social.popfeed.feed.listItem';
const mocks = vi.hoisted(() => ({
	locals: {} as Record<string, unknown>,
	contrailGet: vi.fn(),
	authenticatedPost: vi.fn(),
	metadata: vi.fn()
}));

vi.mock('$app/server', () => ({
	command: (_schema: unknown, handler: (...args: unknown[]) => unknown) =>
		Object.assign(handler, { __: { type: 'command' } }),
	getRequestEvent: () => ({ locals: mocks.locals })
}));
vi.mock('$lib/contrail-client.server', () => ({
	contrail: {
		get: mocks.contrailGet,
		authenticated: () => ({ post: mocks.authenticatedPost })
	}
}));
vi.mock('$lib/tmdb.server', () => ({ getReviewRecordMetadata: mocks.metadata }));
vi.mock('@svelte-atproto/oauth/helper', () => {
	let tid = 0;
	return { createTID: () => `tid${++tid}` };
});

import { saveFavorites } from './list-write.remote';

type Call = { collection: string; record?: Record<string, unknown>; rkey: string };
const save = saveFavorites as unknown as (input: {
	items: Array<{ creativeWorkType: 'movie' | 'tv_show'; tmdbId: number; title: string }>;
}) => Promise<{ uri: string }>;

function setup(lists: unknown[], items: unknown[]) {
	const created: Call[] = [];
	const deleted: Call[] = [];
	const put: Call[] = [];
	mocks.locals = {
		did: DID,
		client: {
			get: vi.fn(
				async (method: string, { params }: { params: { rkey?: string; collection: string } }) => {
					if (method === 'com.atproto.repo.listRecords') {
						return { ok: true, data: { records: params.collection === ITEM ? items : lists } };
					}
					return {
						ok: true,
						data: {
							cid: 'new-list-cid',
							value: created.find((call) => call.rkey === params.rkey)?.record
						}
					};
				}
			)
		}
	};
	mocks.authenticatedPost.mockImplementation(
		async (method: string, { input }: { input: Call & { repo: string } }) => {
			if (method === 'com.atproto.repo.createRecord') created.push(input);
			if (method === 'com.atproto.repo.putRecord') put.push(input);
			if (method === 'com.atproto.repo.deleteRecord') deleted.push(input);
			return {
				ok: true,
				data: { uri: `at://${DID}/${input.collection}/${input.rkey}`, cid: 'cid' }
			};
		}
	);
	return { created, deleted, put };
}

const movie = (tmdbId: number) => ({
	creativeWorkType: 'movie' as const,
	tmdbId,
	title: `Film ${tmdbId}`
});
const listItem = (rkey: string, tmdbId: number) => ({
	uri: `at://${DID}/${ITEM}/${rkey}`,
	cid: `cid-${rkey}`,
	did: DID,
	value: {
		$type: ITEM,
		listUri: `at://${DID}/${LIST}/fav`,
		creativeWorkType: 'movie',
		identifiers: { tmdbId: String(tmdbId) },
		title: `Film ${tmdbId}`,
		addedAt: '2026-01-01T00:00:00.000Z'
	}
});

beforeEach(() => {
	vi.clearAllMocks();
	mocks.metadata.mockImplementation(async (tmdbId: number) => ({
		title: `Film ${tmdbId}`,
		genres: ['Drama'],
		releaseDate: '2020-01-01',
		imdbId: null,
		backdrop: null
	}));
});

describe('saveFavorites', () => {
	it('creates an ordered favorites list when the person has none', async () => {
		const { created, put, deleted } = setup([], []);
		await save({ items: [movie(1), movie(2)] });

		const list = created.find((call) => call.collection === LIST);
		expect(list?.record).toMatchObject({
			$type: LIST,
			name: 'Favorites',
			listType: 'favorites',
			ordered: true
		});
		const items = created.filter((call) => call.collection === ITEM);
		expect(items.map((call) => call.record)).toMatchObject([
			{
				listType: 'favorites',
				identifiers: { tmdbId: '1' },
				creativeWorkType: 'movie',
				title: 'Film 1',
				genres: ['Drama']
			},
			{ identifiers: { tmdbId: '2' } }
		]);
		expect(put).toHaveLength(1);
		expect(put[0].record?.itemOrder).toEqual(
			items.map((call) => `at://${DID}/${ITEM}/${call.rkey}`)
		);
		expect(deleted).toEqual([]);
	});

	it('reorders, replaces a slot and keeps the rest of an existing list', async () => {
		const listRecord = {
			uri: `at://${DID}/${LIST}/fav`,
			cid: 'list-cid',
			value: {
				$type: LIST,
				name: 'My favs',
				listType: 'favorites',
				createdAt: '2025-01-01T00:00:00.000Z',
				description: 'kept'
			}
		};
		const current = [1, 2, 3, 4, 5].map((id) => listItem(`i${id}`, id));
		const { created, put, deleted } = setup(
			[{ ...listRecord, value: { ...listRecord.value, itemOrder: current.map((i) => i.uri) } }],
			current
		);
		await save({ items: [movie(2), movie(1), movie(9), movie(4)] });

		expect(created.map((call) => call.collection)).toEqual([ITEM]);
		const newUri = `at://${DID}/${ITEM}/${created[0].rkey}`;
		expect(put[0]).toMatchObject({ rkey: 'fav', swapRecord: 'list-cid' });
		expect(put[0].record).toMatchObject({ name: 'My favs', description: 'kept', ordered: true });
		expect(put[0].record?.itemOrder).toEqual([
			current[1].uri,
			current[0].uri,
			newUri,
			current[3].uri,
			current[4].uri
		]);
		expect(deleted).toEqual([expect.objectContaining({ rkey: 'i3', swapRecord: 'cid-i3' })]);
		expect(mocks.metadata).toHaveBeenCalledTimes(1);
	});

	it.each([false, true])(
		'edits the fourth distinct favorite with duplicates (replace: %s)',
		async (replace) => {
			const current = [1, 2, 2, 3, 4, 5].map((id, i) => listItem(`i${i}`, id));
			const ordinary = `at://${DID}/${LIST}/ordinary`;
			const other = [listItem('a', 2), listItem('b', 2)].map((item) => ({
				...item,
				value: { ...item.value, listUri: ordinary }
			}));
			const { created, put, deleted } = setup(
				[
					{
						uri: ordinary,
						cid: 'other',
						value: { $type: LIST, name: 'Favorites', itemOrder: other.map((i) => i.uri) }
					},
					{
						uri: current[0].value.listUri,
						cid: 'fav',
						value: {
							$type: LIST,
							name: 'Favorites',
							listType: 'favorites',
							itemOrder: current.map((i) => i.uri)
						}
					}
				],
				[...current].reverse().concat(other)
			);
			await save({ items: (replace ? [1, 2, 3, 9] : [1, 2, 3]).map(movie) });
			expect(created).toHaveLength(replace ? 1 : 0);
			expect(put).toHaveLength(1);
			expect(put[0].rkey).toBe('fav');
			expect(put[0].record?.itemOrder).toEqual([
				current[0].uri,
				current[1].uri,
				current[3].uri,
				...(replace ? [`at://${DID}/${ITEM}/${created[0].rkey}`] : []),
				current[5].uri
			]);
			expect(deleted.map((call) => call.rkey).sort()).toEqual(['i2', 'i4']);
		}
	);

	it('does not silently discard a note on a duplicate favorite', async () => {
		const first = listItem('a', 1);
		const second = listItem('b', 1);
		const { created, put, deleted } = setup(
			[
				{
					uri: first.value.listUri,
					cid: 'fav',
					value: {
						$type: LIST,
						name: 'Favorites',
						listType: 'favorites',
						itemOrder: [first.uri, second.uri]
					}
				}
			],
			[first, { ...second, value: { ...second.value, description: 'keep' } }]
		);
		await expect(save({ items: [movie(1)] })).rejects.toMatchObject({ status: 409 });
		expect([...created, ...put, ...deleted]).toEqual([]);
	});

	it('edits the newest of several favorites lists', async () => {
		const favList = (rkey: string) => ({
			uri: `at://${DID}/${LIST}/${rkey}`,
			cid: `cid-${rkey}`,
			value: { $type: LIST, name: 'Favorites', listType: 'favorites', ordered: true, itemOrder: [] }
		});
		// The PDS lists oldest first.
		const { created, put } = setup([favList('3kaaa'), favList('3kbbb')], []);
		await save({ items: [movie(1)] });

		expect(created.map((call) => call.collection)).toEqual([ITEM]);
		expect(created[0].record?.listUri).toBe(`at://${DID}/${LIST}/3kbbb`);
		expect(put[0]).toMatchObject({ rkey: '3kbbb', swapRecord: 'cid-3kbbb' });
	});

	it('keeps non-film items and their order', async () => {
		const book = {
			...listItem('book', 0),
			value: {
				...listItem('book', 0).value,
				creativeWorkType: 'book',
				identifiers: { isbn13: '9780000000000' },
				title: 'A book'
			}
		};
		const films = [1, 2].map((id) => listItem(`i${id}`, id));
		const order = [films[0].uri, book.uri, films[1].uri];
		const { put, deleted } = setup(
			[
				{
					uri: `at://${DID}/${LIST}/fav`,
					cid: 'list-cid',
					value: { $type: LIST, name: 'Favorites', listType: 'favorites', itemOrder: order }
				}
			],
			[...films, book]
		);
		await save({ items: [movie(2)] });

		expect(put[0].record?.itemOrder).toEqual([films[1].uri, book.uri]);
		expect(deleted.map((call) => call.rkey)).toEqual(['i1']);
	});

	it('requires a session', async () => {
		mocks.locals = {};
		await expect(save({ items: [] })).rejects.toMatchObject({ status: 401 });
	});
});
