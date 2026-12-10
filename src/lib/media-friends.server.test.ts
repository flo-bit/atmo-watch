import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ contrailGet: vi.fn(), getFollowedDids: vi.fn() }));
vi.mock('$lib/contrail-client.server', () => ({ contrail: { get: mocks.contrailGet } }));
vi.mock('$lib/home-signed-in.server', () => ({ getFollowedDids: mocks.getFollowedDids }));

import type { Client } from '@atcute/client';
import type { Did } from '@atcute/lexicons';
import { loadMediaFriends, summarizeFriends } from './media-friends.server';

const VIEWER = 'did:plc:viewer' as Did;
const client = {} as Client;
const media = { tmdbId: 123, creativeWorkType: 'movie' as const };

function writtenReview(did: string, tmdbId = '123') {
	return {
		uri: `at://${did}/social.popfeed.feed.review/r1`,
		did,
		value: {
			creativeWorkType: 'movie',
			identifiers: { tmdbId },
			title: 'Example',
			createdAt: '2026-11-01T12:00:00.000Z',
			rating: 8,
			text: 'Great'
		}
	};
}

beforeEach(() => {
	mocks.contrailGet.mockReset();
	mocks.getFollowedDids.mockReset();
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('summarizeFriends', () => {
	it('averages only friends who rated it', () => {
		const author = { did: 'did:plc:a', handle: 'a.test' };
		expect(summarizeFriends([{ author, rating: 8 }, { author, rating: 5 }, { author }])).toEqual({
			score: 6.5,
			ratingCount: 2
		});
		expect(summarizeFriends([{ author }])).toEqual({ score: null, ratingCount: 0 });
	});
});

describe('loadMediaFriends', () => {
	it('loads the follows, their logs of this title and their written reviews', async () => {
		mocks.getFollowedDids.mockResolvedValue(['did:plc:a', 'did:plc:b']);
		mocks.contrailGet.mockImplementation(async (method: string) =>
			method === 'watch.atmo.review.listMediaFriends'
				? {
						ok: true,
						data: {
							items: [
								{ did: 'did:plc:a', rating: 9, watchedAt: '2026-11-01T12:00:00.000Z' },
								{ did: 'did:plc:b' }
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
					}
				: method === 'watch.atmo.like.getViewerLikes'
					? {
							ok: true,
							data: {
								likes: [
									{
										uri: 'at://viewer/like/1',
										subjectUri: 'at://did:plc:a/social.popfeed.feed.review/r1'
									}
								]
							}
						}
					: {
							ok: true,
							data: { records: [writtenReview('did:plc:a'), writtenReview('did:plc:b', '999')] }
						}
		);
		const result = await loadMediaFriends(VIEWER, client, media);
		expect(result.score).toBe(9);
		expect(result.ratingCount).toBe(1);
		expect(result.friends.map((friend) => [friend.author.handle, friend.rating])).toEqual([
			['a.test', 9],
			['did:plc:b', undefined]
		]);
		expect(result.reviews).toHaveLength(1);
		expect(result.reviews[0].viewerLikeUri).toBe('at://viewer/like/1');
		const reviewParams = mocks.contrailGet.mock.calls.find(
			([method]) => method === 'watch.atmo.review.listWrittenByActors'
		)?.[1].params;
		expect(reviewParams).toMatchObject({
			actors: ['did:plc:a', 'did:plc:b'],
			creativeWorkType: 'movie',
			identifiersTmdbId: '123'
		});
		expect(reviewParams).not.toHaveProperty('hydrateLikes');
	});

	it('is empty without a client or follows, and on errors', async () => {
		const empty = { friends: [], score: null, ratingCount: 0, reviews: [] };
		expect(await loadMediaFriends(VIEWER, null, media)).toEqual(empty);
		mocks.getFollowedDids.mockResolvedValue([]);
		expect(await loadMediaFriends(VIEWER, client, media)).toEqual(empty);
		expect(mocks.contrailGet).not.toHaveBeenCalled();
		mocks.getFollowedDids.mockRejectedValue(new Error('PDS down'));
		expect(await loadMediaFriends(VIEWER, client, media)).toEqual(empty);
	});
});
