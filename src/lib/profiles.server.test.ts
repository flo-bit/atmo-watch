import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installTestCache } from '$lib/testing/cache';

const mocks = vi.hoisted(() => ({ get: vi.fn(), resolveAccount: vi.fn() }));
vi.mock('$lib/contrail-client.server', () => ({
	contrail: { get: mocks.get },
	resolveAccount: mocks.resolveAccount
}));
vi.mock('@svelte-atproto/oauth/server/stores/cloudflare', () => ({ cloudflareKV: vi.fn() }));

import { getActorProfile, getCachedActorProfile } from './profiles.server';

const did = 'did:plc:alice';

beforeEach(() => vi.clearAllMocks());

describe('getActorProfile', () => {
	it('uses the Bluesky profile record when there is one', async () => {
		mocks.get.mockResolvedValue({
			ok: true,
			data: {
				profiles: [
					{
						collection: 'app.bsky.actor.profile',
						did,
						handle: 'alice.test',
						value: { displayName: 'Alice' }
					}
				]
			}
		});
		expect(await getActorProfile('alice.test')).toMatchObject({
			did,
			handle: 'alice.test',
			displayName: 'Alice',
			avatarUrl: undefined
		});
		expect(mocks.resolveAccount).not.toHaveBeenCalled();
	});

	it('uses the DID when the handle does not verify', async () => {
		mocks.get.mockResolvedValue({
			ok: true,
			data: {
				profiles: [
					{ collection: 'app.bsky.actor.profile', did, handle: 'handle.invalid', value: {} }
				]
			}
		});
		expect(await getActorProfile(did)).toMatchObject({ did, handle: did });
	});

	it('prefers the popfeed banner and marks it as custom', async () => {
		const bsky = {
			collection: 'app.bsky.actor.profile',
			did,
			handle: 'alice.test',
			value: { banner: { ref: { $link: 'bafybsky' } } }
		};
		const popfeed = {
			collection: 'social.popfeed.actor.profile',
			did,
			handle: 'alice.test',
			value: { banner: { ref: { $link: 'bafypop' } } }
		};
		mocks.get.mockResolvedValue({ ok: true, data: { profiles: [bsky, popfeed] } });
		const custom = await getActorProfile(did);
		expect(custom?.bannerUrl).toContain('bafypop');
		expect(custom?.customBanner).toBe(true);

		mocks.get.mockResolvedValue({
			ok: true,
			data: { profiles: [bsky, { ...popfeed, value: { displayName: 'Alice' } }] }
		});
		const fallback = await getActorProfile(did);
		expect(fallback?.bannerUrl).toContain('bafybsky');
		expect(fallback?.customBanner).toBeUndefined();
	});

	it('falls back to the handle for an account without a profile record', async () => {
		mocks.get.mockResolvedValue({ ok: false, status: 404, data: { error: 'Profile not found' } });
		mocks.resolveAccount.mockResolvedValue({ did, handle: 'alice.test' });
		expect(await getActorProfile(did)).toEqual({ did, handle: 'alice.test' });
		expect(mocks.resolveAccount).toHaveBeenCalledWith(did);
	});

	it('returns null when the account does not resolve', async () => {
		mocks.get.mockResolvedValue({ ok: false, status: 404, data: {} });
		mocks.resolveAccount.mockResolvedValue(null);
		expect(await getActorProfile('nobody.test')).toBeNull();

		mocks.get.mockResolvedValue({ ok: false, status: 400, data: {} });
		expect(await getActorProfile('nobody.invalid')).toBeNull();
		expect(mocks.resolveAccount).toHaveBeenCalledTimes(1);
	});

	it('throws when Contrail fails', async () => {
		mocks.get.mockResolvedValue({ ok: false, status: 500, data: {} });
		await expect(getActorProfile(did)).rejects.toThrow();
	});
});

describe('getCachedActorProfile', () => {
	it('only shares the viewer read within one request and freshness mode', async () => {
		const locals: App.Locals = { did, session: null, client: null };
		mocks.get.mockResolvedValue({ ok: false, status: 400 });
		const first = getCachedActorProfile(did, true, locals);
		expect(getCachedActorProfile(did, true, locals)).toBe(first);
		await Promise.all([
			first,
			getCachedActorProfile(did, true, { ...locals }),
			getCachedActorProfile(did, false, locals)
		]);
		expect(mocks.get).toHaveBeenCalledTimes(3);
	});

	it('shares a lookup for a minute, by DID or case-insensitive handle, unless fresh', async () => {
		installTestCache();
		mocks.get.mockResolvedValue({
			ok: true,
			data: {
				profiles: [
					{
						collection: 'app.bsky.actor.profile',
						did: 'did:plc:cached',
						handle: 'cached.test',
						value: { displayName: 'Cached' }
					}
				]
			}
		});
		expect(await getCachedActorProfile('Cached.test')).toMatchObject({ displayName: 'Cached' });
		expect(await getCachedActorProfile('cached.test')).toMatchObject({ displayName: 'Cached' });
		expect(mocks.get).toHaveBeenCalledTimes(1);
		await getCachedActorProfile('cached.test', true);
		expect(mocks.get).toHaveBeenCalledTimes(2);
	});

	it('does not cache accounts that do not exist', async () => {
		installTestCache();
		mocks.get.mockResolvedValue({ ok: false, status: 400, data: {} });
		expect(await getCachedActorProfile('missing.test')).toBeNull();
		expect(await getCachedActorProfile('missing.test')).toBeNull();
		expect(mocks.get).toHaveBeenCalledTimes(2);
	});
});
