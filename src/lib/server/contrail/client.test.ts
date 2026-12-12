import { Client } from '@atcute/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const handle = vi.hoisted(() => vi.fn());
const markViewerWrote = vi.hoisted(() => vi.fn());
vi.mock('./runtime', () => ({ handleContrailRequest: handle }));
vi.mock('../fresh', () => ({ markViewerWrote }));
import { createEmbeddedClient } from './client';

beforeEach(() => {
	handle.mockReset();
	markViewerWrote.mockReset();
});

describe('embedded client transport', () => {
	it('reads from the current D1 binding with no global network fetch', async () => {
		const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected HTTP'));
		try {
			let db = {} as D1Database;
			const client = createEmbeddedClient(() => db);
			handle.mockImplementation(async () => Response.json({ records: [] }));
			expect((await client.get('watch.atmo.review.listRecords', { params: {} })).ok).toBe(true);
			expect(handle.mock.calls[0][1]).toBe(db);
			expect((handle.mock.calls[0][0] as Request).url).toContain(
				'/xrpc/watch.atmo.review.listRecords'
			);
			db = {} as D1Database;
			await client.get('watch.atmo.review.listRecords', { params: {} });
			expect(handle.mock.calls[1][1]).toBe(db);
			expect(client.scope).toBeNull();
			expect(network).not.toHaveBeenCalled();
			// Reads are not writes: the viewer's pages keep using the shared caches.
			expect(markViewerWrote).not.toHaveBeenCalled();
		} finally {
			network.mockRestore();
		}
	});

	it('keeps generated Social methods, repeated actors and opaque cursors on the embedded transport', async () => {
		const pds = vi.fn().mockRejectedValue(new Error('Unexpected PDS request'));
		const client = createEmbeddedClient(() => ({}) as D1Database).authenticated(
			new Client({ handler: pds })
		);
		handle.mockImplementation(async () => Response.json({ records: [], cursor: 'next' }));
		const actors = ['did:plc:a', 'did:plc:b'] as const;
		const cursor = 'a+b/c==';
		const response = await client.get('watch.atmo.review.listWrittenByActors', {
			params: { actors: [...actors], cursor, profiles: true, limit: 4 }
		});
		expect(response.ok && response.data.cursor).toBe('next');
		const url = new URL((handle.mock.calls[0][0] as Request).url);
		expect(url.pathname).toBe('/xrpc/watch.atmo.review.listWrittenByActors');
		expect(url.searchParams.getAll('actors')).toEqual(actors);
		expect(url.searchParams.get('cursor')).toBe(cursor);
		expect(url.searchParams.get('profiles')).toBe('true');
		expect(pds).not.toHaveBeenCalled();
		expect(markViewerWrote).not.toHaveBeenCalled();
	});

	it('sends writes to the PDS and notifies the embedded AppView without minting a service token', async () => {
		const uri = 'at://did:plc:abc/social.popfeed.feed.review/test';
		const pds = vi.fn().mockImplementation(async () => Response.json({ uri, cid: 'cid' }));
		const client = createEmbeddedClient(() => ({}) as D1Database).authenticated(
			new Client({ handler: pds })
		);
		handle.mockImplementation(async () => Response.json({ errors: [] }));
		const response = await client.post('com.atproto.repo.createRecord', {
			input: {
				repo: 'did:plc:abc',
				collection: 'social.popfeed.feed.review',
				record: { text: 'test' }
			}
		});
		expect(response.ok).toBe(true);
		expect(pds).toHaveBeenCalledTimes(1);
		expect(pds.mock.calls[0][0]).toContain('com.atproto.repo.createRecord');
		expect(handle).toHaveBeenCalledTimes(1);
		const request = handle.mock.calls[0][0] as Request;
		expect(request.url).toBe('https://atmo.watch/xrpc/watch.atmo.notifyOfUpdate');
		expect(await request.json()).toEqual({ uris: [uri] });
		expect(request.headers.has('authorization')).toBe(false);
		// The writer's next pages skip the shared caches, so they see what they wrote.
		expect(markViewerWrote).toHaveBeenCalledOnce();
	});

	it('does not fail a committed PDS write when notification fails', async () => {
		const pds = new Client({
			handler: async () =>
				Response.json({ uri: 'at://did:plc:abc/social.popfeed.feed.review/test', cid: 'cid' })
		});
		const onNotificationError = vi.fn();
		const client = createEmbeddedClient(() => ({}) as D1Database).authenticated(pds, {
			onNotificationError
		});
		handle.mockRejectedValue(new Error('D1 unavailable'));
		expect(
			(
				await client.post('com.atproto.repo.createRecord', {
					input: { repo: 'did:plc:abc', collection: 'social.popfeed.feed.review', record: {} }
				})
			).ok
		).toBe(true);
		expect(onNotificationError).toHaveBeenCalledOnce();
	});
});
