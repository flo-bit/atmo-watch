import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ contrailGet: vi.fn() }));
vi.mock('$lib/contrail-client.server', () => ({ contrail: { get: mocks.contrailGet } }));

import type { Client } from '@atcute/client';
import type { Did } from '@atcute/lexicons';
import {
	MAX_FOLLOWS,
	clearFollowsCache,
	getFollowedDids,
	getFriendActivity,
	loadFriends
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
});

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

	it('keeps the follows read so far when time runs out', async () => {
		const { client } = followClient([['did:plc:a'], ['did:plc:b']], { hang: 1 });
		expect(await getFollowedDids(client, VIEWER, 50)).toEqual(['did:plc:a']);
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
			followsCount: 0,
			error: false
		});
	});
});
