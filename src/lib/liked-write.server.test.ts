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

import { loadMediaListState, setLikedStatus } from './list-write.remote';

type Call = { collection: string; record?: Record<string, unknown>; rkey: string };
const media = { creativeWorkType: 'movie' as const, tmdbId: 603, title: 'The Matrix' };
const setLiked = setLikedStatus as unknown as (input: {
	media: typeof media;
	liked: boolean;
}) => Promise<{ liked: boolean }>;
const loadState = loadMediaListState as unknown as (input: {
	creativeWorkType: 'movie';
	tmdbId: number;
}) => Promise<{ lists: { uri: string }[]; liked: boolean }>;

const likedList = {
	uri: `at://${DID}/${LIST}/liked`,
	cid: 'c',
	value: { $type: LIST, name: 'Liked', listType: 'liked' }
};
const otherList = {
	uri: `at://${DID}/${LIST}/other`,
	cid: 'c',
	value: { $type: LIST, name: 'Liked', createdAt: '2026-01-01T00:00:00.000Z' }
};
const likedItem = {
	uri: `at://${DID}/${ITEM}/item1`,
	cid: 'item-cid',
	did: DID,
	value: {
		$type: ITEM,
		listUri: likedList.uri,
		creativeWorkType: 'movie',
		identifiers: { tmdbId: '603' },
		title: 'The Matrix',
		addedAt: '2026-01-01T00:00:00.000Z'
	}
};

function setup(lists: unknown[], items: unknown[]) {
	const created: Call[] = [];
	const deleted: Call[] = [];
	mocks.locals = {
		did: DID,
		client: {
			get: vi.fn(async () => ({ ok: true, data: { records: lists } }))
		}
	};
	mocks.contrailGet.mockResolvedValue({ ok: true, data: { records: items } });
	mocks.authenticatedPost.mockImplementation(
		async (method: string, { input }: { input: Call & { repo: string } }) => {
			if (method === 'com.atproto.repo.createRecord') created.push(input);
			if (method === 'com.atproto.repo.deleteRecord') deleted.push(input);
			return { ok: true, data: { uri: `at://${DID}/${input.collection}/${input.rkey}` } };
		}
	);
	return { created, deleted };
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.metadata.mockResolvedValue({ title: 'The Matrix', genres: ['Action'], backdrop: null });
});

describe('liked films', () => {
	it('creates the Liked list on first like', async () => {
		const { created } = setup([otherList], []);
		await setLiked({ media, liked: true });
		expect(created.map((call) => call.record)).toMatchObject([
			{ $type: LIST, name: 'Liked', listType: 'liked', ordered: false },
			{ $type: ITEM, listUri: `at://${DID}/${LIST}/tid1`, listType: 'liked' }
		]);
	});

	it('reuses the Liked list and does not add a film twice', async () => {
		const { created } = setup([likedList], []);
		await setLiked({ media, liked: true });
		expect(created).toHaveLength(1);
		expect(created[0].record).toMatchObject({ listUri: likedList.uri, listType: 'liked' });

		const again = setup([likedList], [likedItem]);
		await setLiked({ media, liked: true });
		expect(again.created).toHaveLength(0);
	});

	it('unlikes by deleting the item', async () => {
		const { deleted, created } = setup([likedList], [likedItem]);
		await setLiked({ media, liked: false });
		expect(created).toHaveLength(0);
		expect(deleted).toMatchObject([{ collection: ITEM, rkey: 'item1', swapRecord: 'item-cid' }]);
	});

	it('reports liked separately and keeps the Liked list out of the list menu', async () => {
		setup([likedList, otherList], [likedItem]);
		const state = await loadState({ creativeWorkType: 'movie', tmdbId: 603 });
		expect(state.liked).toBe(true);
		expect(state.lists.map((list) => list.uri)).toEqual([otherList.uri]);
	});
});
