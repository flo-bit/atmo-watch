import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ contrailGet: vi.fn() }));
vi.mock('$lib/contrail-client.server', () => ({ contrail: { get: mocks.contrailGet } }));
/** What the current request left running after its response (`waitUntil`). */
const afterResponse = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock('$app/server', () => ({
	getRequestEvent: () => ({
		locals: {},
		platform: { context: { waitUntil: (work: Promise<unknown>) => afterResponse.push(work) } }
	})
}));

import type { Client } from '@atcute/client';
import type { Did } from '@atcute/lexicons';
import { testDb } from '$lib/server/og/testing';
import { d1FollowsStore } from '$lib/server/follows-store';
import {
	FOLLOWS_FRESH_MS,
	FRIEND_REVIEWS_PAGE_SIZE,
	MAX_FOLLOWS,
	clearFollowsCache,
	getFollowedDids,
	getFriendActivity,
	getFriendReviews,
	getFriendReviewsPage,
	loadFriendReviewsPage,
	loadFriends,
	loadMoreFriendReviews
} from './home-signed-in.server';

const VIEWER = 'did:plc:viewer' as Did;

function followClient(pages: string[][], options: { fail?: boolean; hang?: number } = {}) {
	const get = vi.fn(
		async (
			_method: string,
			{ params, signal }: { params: { cursor?: string }; signal: AbortSignal }
		) => {
			const index = Number(params.cursor ?? 0);
			if (options.fail) return { ok: false, status: 500, data: {} };
			if (options.hang !== undefined && index >= options.hang) {
				await new Promise((_, reject) =>
					signal.addEventListener('abort', () => reject(signal.reason), { once: true })
				);
			}
			return {
				ok: true,
				status: 200,
				data: {
					records: pages[index].map((subject) => ({ value: { subject } })),
					...(index + 1 < pages.length ? { cursor: String(index + 1) } : {})
				}
			};
		}
	);
	return { client: { get } as unknown as Client, get };
}

beforeEach(() => {
	clearFollowsCache();
	mocks.contrailGet.mockReset();
	afterResponse.length = 0;
});

/** Waits for everything the request handed to `waitUntil`, including work started meanwhile. */
async function responseWorkDone() {
	for (let settled = 0; settled < afterResponse.length;) {
		settled = afterResponse.length;
		await Promise.all(afterResponse);
	}
}

describe('getFollowedDids', () => {
	it('reads every page, drops invalid subjects, duplicates and the viewer, and caches per viewer', async () => {
		const { client, get } = followClient([
			['did:plc:a', 'not-a-did', VIEWER],
			['did:plc:b', 'did:plc:a']
		]);
		expect(await getFollowedDids(client, VIEWER)).toEqual(['did:plc:a', 'did:plc:b']);
		expect(await getFollowedDids(client, VIEWER)).toEqual(['did:plc:a', 'did:plc:b']);
		expect(get).toHaveBeenCalledTimes(2);
		expect(get.mock.calls[0][1].params).toMatchObject({
			repo: VIEWER,
			collection: 'app.bsky.graph.follow'
		});
	});

	it('stops at the cap', async () => {
		const pages = Array.from({ length: 30 }, (_, page) =>
			Array.from({ length: 100 }, (_, index) => `did:plc:p${page}x${index}`)
		);
		const { client } = followClient(pages);
		expect(await getFollowedDids(client, VIEWER)).toHaveLength(MAX_FOLLOWS);
	});

	it('uses the follows read so far when time runs out, and reads the rest after the response', async () => {
		const store = d1FollowsStore(testDb({ schema: false }).db);
		const { client, get } = followClient([['did:plc:a'], ['did:plc:b']]);
		const answer = get.getMockImplementation()!;
		// Only the page's own read is slow on its second page.
		get
			.mockImplementationOnce(answer)
			.mockImplementationOnce(
				async (_method, { signal }) =>
					new Promise((_, reject) =>
						signal.addEventListener('abort', () => reject(signal.reason), { once: true })
					)
			);
		expect(await getFollowedDids(client, VIEWER, { deadlineMs: 50, store })).toEqual(['did:plc:a']);
		await responseWorkDone();
		expect(await store.read(VIEWER)).toMatchObject({ dids: ['did:plc:a', 'did:plc:b'] });
		expect(await getFollowedDids(client, VIEWER, { store })).toEqual(['did:plc:a', 'did:plc:b']);
		expect(get).toHaveBeenCalledTimes(4);
	});
});

describe('stored follows', () => {
	it('stores what it read, and later pages use it without asking the PDS', async () => {
		const store = d1FollowsStore(testDb({ schema: false }).db);
		expect(await store.read(VIEWER)).toBeNull();
		const first = followClient([['did:plc:a', 'did:plc:b']]);
		expect(await getFollowedDids(first.client, VIEWER, { store })).toEqual([
			'did:plc:a',
			'did:plc:b'
		]);
		await responseWorkDone();
		expect((await store.read(VIEWER))?.dids).toEqual(['did:plc:a', 'did:plc:b']);

		// Another isolate: nothing in memory, the stored follows are fresh.
		clearFollowsCache();
		const second = followClient([['did:plc:c']]);
		expect(await getFollowedDids(second.client, VIEWER, { store })).toEqual([
			'did:plc:a',
			'did:plc:b'
		]);
		expect(second.get).not.toHaveBeenCalled();
	});

	it('uses old follows at once and reads them again after the response', async () => {
		const store = d1FollowsStore(testDb({ schema: false }).db);
		await store.write(VIEWER, {
			dids: ['did:plc:old' as Did],
			fetchedAt: Date.now() - FOLLOWS_FRESH_MS - 1
		});
		const { client, get } = followClient([['did:plc:new']]);
		expect(await getFollowedDids(client, VIEWER, { store })).toEqual(['did:plc:old']);
		// One waitUntil covers reading them again and storing them.
		expect(afterResponse).toHaveLength(1);
		await responseWorkDone();
		expect((await store.read(VIEWER))?.dids).toEqual(['did:plc:new']);
		expect(await getFollowedDids(client, VIEWER, { store })).toEqual(['did:plc:new']);
		expect(get).toHaveBeenCalledTimes(1);
	});

	it('keeps the stored list when reading it again fails', async () => {
		const store = d1FollowsStore(testDb({ schema: false }).db);
		const old = ['did:plc:a', 'did:plc:b', 'did:plc:c'] as Did[];
		await store.write(VIEWER, { dids: old, fetchedAt: Date.now() - FOLLOWS_FRESH_MS - 1 });
		vi.spyOn(console, 'error').mockImplementation(() => {});
		// The second page fails.
		const { client, get } = followClient([['did:plc:a'], ['did:plc:b']]);
		get.mockImplementationOnce(async () => ({
			ok: true,
			status: 200,
			data: { records: [{ value: { subject: 'did:plc:a' } }], cursor: '1' }
		}));
		get.mockImplementationOnce(async () => {
			throw new Error('PDS down');
		});
		expect(await getFollowedDids(client, VIEWER, { store })).toEqual(old);
		await responseWorkDone();
		expect(get).toHaveBeenCalledTimes(2);
		expect((await store.read(VIEWER))?.dids).toEqual(old);
	});

	it('never replaces stored follows with older ones', async () => {
		const store = d1FollowsStore(testDb({ schema: false }).db);
		await store.write(VIEWER, { dids: ['did:plc:new' as Did], fetchedAt: 2_000 });
		await store.write(VIEWER, { dids: ['did:plc:old' as Did], fetchedAt: 1_000 });
		expect(await store.read(VIEWER)).toEqual({ dids: ['did:plc:new'], fetchedAt: 2_000 });
	});
});

describe('getFriendActivity', () => {
	it('maps items with their author', async () => {
		mocks.contrailGet.mockResolvedValue({
			ok: true,
			data: {
				items: [
					{
						uri: 'at://did:plc:a/social.popfeed.feed.review/1',
						did: 'did:plc:a',
						kind: 'review',
						creativeWorkType: 'movie',
						tmdbId: 603,
						title: 'The Matrix',
						posterUrl: 'https://image.tmdb.org/t/p/w500/m.jpg',
						watchedAt: '2026-11-01T12:00:00.000Z',
						rating: 9,
						isRevisit: true,
						hasText: false
					}
				],
				profiles: [
					{
						did: 'did:plc:a',
						handle: 'a.test',
						collection: 'app.bsky.actor.profile',
						value: { displayName: 'A' }
					}
				]
			}
		});
		const [entry] = await getFriendActivity(['did:plc:a' as Did]);
		expect(entry).toMatchObject({
			author: { did: 'did:plc:a', handle: 'a.test', displayName: 'A' },
			media: { tmdbId: 603, title: 'The Matrix' },
			rating: 9,
			isRevisit: true,
			kind: 'review'
		});
		expect(mocks.contrailGet.mock.calls[0]).toEqual([
			'watch.atmo.review.listActivity',
			{ params: { actors: ['did:plc:a'], limit: 12 } }
		]);
	});

	it('does not query without follows', async () => {
		expect(await getFriendActivity([])).toEqual([]);
		expect(mocks.contrailGet).not.toHaveBeenCalled();
	});
});

describe('loadFriends', () => {
	it('reports an error, not an empty network, when follows cannot be read', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { client } = followClient([[]], { fail: true });
		expect(await loadFriends(VIEWER, client)).toMatchObject({
			activity: [],
			reviews: [],
			error: true
		});
	});

	it('is empty without error when the viewer follows nobody', async () => {
		const { client } = followClient([[]]);
		expect(await loadFriends(VIEWER, client)).toEqual({
			activity: [],
			reviews: [],
			moreReviews: false,
			followsCount: 0,
			error: false
		});
	});
});

function writtenRecord(n: number, did = 'did:plc:a') {
	return {
		uri: `at://${did}/social.popfeed.feed.review/r${n}`,
		did,
		collection: 'social.popfeed.feed.review',
		rkey: `r${n}`,
		cid: 'cid',
		time_us: n,
		value: {
			$type: 'social.popfeed.feed.review',
			creativeWorkType: 'movie',
			identifiers: { tmdbId: String(n) },
			title: `Film ${n}`,
			text: `Review ${n}`,
			rating: 8,
			createdAt: '2026-12-01T00:00:00.000Z'
		}
	};
}

const LIKES = 'watch.atmo.like.getViewerLikes';
const WRITTEN = 'watch.atmo.review.listWrittenByActors';

/** Answers with these pages of written reviews in turn; the viewer liked review 1. */
function serve(...pages: ReturnType<typeof writtenPage>[]) {
	let next = 0;
	mocks.contrailGet.mockImplementation(
		async (method: string, { params }: { params: { subjectUris?: string[] } }) => {
			if (method !== LIKES) return pages[Math.min(next++, pages.length - 1)];
			const liked = (params.subjectUris ?? []).filter((uri) => uri.endsWith('/r1'));
			return {
				ok: true,
				status: 200,
				data: { likes: liked.map((subjectUri) => ({ uri: 'at://like/1', subjectUri })) }
			};
		}
	);
}

function writtenCalls() {
	return mocks.contrailGet.mock.calls.filter(([method]) => method === WRITTEN);
}

function writtenPage(numbers: number[], cursor?: string) {
	return {
		ok: true,
		status: 200,
		data: {
			records: numbers.map((n) => writtenRecord(n)),
			profiles: [
				{ did: 'did:plc:a', handle: 'a.test', collection: 'app.bsky.actor.profile', value: {} }
			],
			...(cursor ? { cursor } : {})
		}
	};
}

describe('getFriendReviewsPage', () => {
	it('passes the cursor through and maps reviews with the viewer like', async () => {
		serve(writtenPage([1, 2], 'next'));
		const page = await getFriendReviewsPage(['did:plc:a' as Did], VIEWER, {
			limit: 2,
			cursor: 'prev'
		});
		expect(page.cursor).toBe('next');
		expect(page.reviews.map((review) => review.text)).toEqual(['Review 1', 'Review 2']);
		expect(page.reviews[0]).toMatchObject({
			author: { handle: 'a.test' },
			viewerLikeUri: 'at://like/1'
		});
		expect(mocks.contrailGet.mock.calls[0]).toEqual([
			WRITTEN,
			{
				params: {
					actors: ['did:plc:a'],
					limit: 2,
					order: 'desc',
					profiles: true,
					cursor: 'prev'
				}
			}
		]);
		// Only the viewer's likes of these reviews, not everyone's.
		expect(mocks.contrailGet.mock.calls[1]).toEqual([
			LIKES,
			{
				params: {
					actor: VIEWER,
					subjectUris: [
						'at://did:plc:a/social.popfeed.feed.review/r1',
						'at://did:plc:a/social.popfeed.feed.review/r2'
					]
				}
			}
		]);
	});

	it('ends when the cursor is missing or repeats, and skips the query without follows', async () => {
		serve(writtenPage([3]), writtenPage([3], 'same'));
		expect((await getFriendReviewsPage(['did:plc:a' as Did], VIEWER, { limit: 2 })).cursor).toBe(
			null
		);
		expect(
			(await getFriendReviewsPage(['did:plc:a' as Did], VIEWER, { limit: 2, cursor: 'same' }))
				.cursor
		).toBe(null);
		expect(await getFriendReviewsPage([], VIEWER, { limit: 2 })).toEqual({
			reviews: [],
			cursor: null
		});
		expect(writtenCalls()).toHaveLength(2);
	});
});

describe('getFriendReviews', () => {
	it('shows three and says there are more when a fourth exists', async () => {
		serve(writtenPage([1, 2, 3, 4], 'next'));
		const result = await getFriendReviews(['did:plc:a' as Did], VIEWER);
		expect(result.reviews).toHaveLength(3);
		expect(result.more).toBe(true);
		expect(mocks.contrailGet.mock.calls[0][1].params.limit).toBe(4);
	});

	it('has no more when everything fits', async () => {
		serve(writtenPage([1, 2]));
		expect((await getFriendReviews(['did:plc:a' as Did], VIEWER)).more).toBe(false);
	});
});

describe('friends reviews page', () => {
	it('loads the first page for the viewer follows', async () => {
		const { client } = followClient([['did:plc:a', 'did:plc:b']]);
		serve(writtenPage([1], 'next'));
		expect(await loadFriendReviewsPage(VIEWER, client)).toMatchObject({
			cursor: 'next',
			followsCount: 2,
			error: false
		});
		expect(mocks.contrailGet.mock.calls[0][1].params).toMatchObject({
			actors: ['did:plc:a', 'did:plc:b'],
			limit: FRIEND_REVIEWS_PAGE_SIZE
		});
	});

	it('reports an error when follows or reviews fail, and without a session', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(await loadFriendReviewsPage(VIEWER, null)).toMatchObject({ error: true, reviews: [] });
		const { client } = followClient([[]], { fail: true });
		expect(await loadFriendReviewsPage(VIEWER, client)).toMatchObject({ error: true });
		clearFollowsCache();
		const ok = followClient([['did:plc:a']]);
		mocks.contrailGet.mockResolvedValue({ ok: false, status: 500, data: {} });
		expect(await loadFriendReviewsPage(VIEWER, ok.client)).toMatchObject({ error: true });
	});

	it('is empty without error when the viewer follows nobody', async () => {
		const { client } = followClient([[]]);
		expect(await loadFriendReviewsPage(VIEWER, client)).toEqual({
			reviews: [],
			cursor: null,
			followsCount: 0,
			error: false
		});
		expect(mocks.contrailGet).not.toHaveBeenCalled();
	});

	it('loads later pages from a cursor', async () => {
		const { client } = followClient([['did:plc:a']]);
		serve(writtenPage([5]));
		expect(await loadMoreFriendReviews(VIEWER, client, 'c1')).toMatchObject({ cursor: null });
		expect(mocks.contrailGet.mock.calls[0][1].params).toMatchObject({ cursor: 'c1' });
	});
});
