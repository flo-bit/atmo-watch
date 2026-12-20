import { expect, it, vi } from 'vitest';
import { atmo } from '@atmo-dev/reporting';
import { likeScope, readScopes, replyScope } from '$lib/bluesky';
import { PREFERRED_CLIENT_SCOPE } from '@atmo-dev/kit/social';

const mocks = vi.hoisted(() => ({ publisher: vi.fn(), auth: vi.fn() }));
vi.mock('$lib/server/mentions', () => ({ publisher: mocks.publisher }));
vi.mock('$env/dynamic/private', () => ({ env: {} }));
vi.mock('@svelte-atproto/oauth/server/stores/cloudflare', () => ({ cloudflareKV: vi.fn() }));
vi.mock('@svelte-atproto/oauth/server', () => ({ createAtprotoAuth: mocks.auth }));

it.each([false, true])(
	'always requests required scopes but gates both Bluesky writes (enabled: %s)',
	async (enabled) => {
		vi.resetModules();
		mocks.publisher.mockReturnValue(enabled ? 'did:plc:publisher' : null);
		const { requestedLoginScope } = await import('./index');
		const advertised = mocks.auth.mock.lastCall![0].scope.split(' ');
		const required = requestedLoginScope(false).split(' ');
		expect(requestedLoginScope()).toBe(requestedLoginScope(false));
		expect(required).toEqual(
			expect.arrayContaining([
				'atproto',
				'repo:social.popfeed.feed.review',
				'repo:social.popfeed.feed.like',
				PREFERRED_CLIENT_SCOPE,
				...readScopes.split(' ')
			])
		);
		expect(required).not.toContain(likeScope);
		expect(required).not.toContain(replyScope);
		const selected = requestedLoginScope(true).split(' ');
		expect(selected).toEqual(enabled ? [...required, replyScope, likeScope] : required);
		expect(selected).not.toContain(atmo.scope);
		expect(advertised).toEqual([...selected, atmo.scope]);
		expect(mocks.auth.mock.lastCall![0].replayGrantedScopes).toEqual([atmo.scope]);
	}
);
