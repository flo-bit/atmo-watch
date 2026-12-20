import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { createAtprotoAuth } from '@svelte-atproto/oauth/server';
import {
	MemoryStore,
	type AuthorizeOptions,
	type OAuthClientOptions,
	type StoredSession,
	type StoredState
} from '@atcute/oauth-node-client';
import { intake } from '@atmo-dev/reporting';
import { loginScope } from './login-scopes';
import { likeScope } from '$lib/bluesky';

// RSVP-style synthetic exchange: installed server cookie, callback, conservation and replay logic.
const fake = vi.hoisted(() => ({
	did: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa' as const,
	event: {} as RequestEvent,
	grant: '',
	requested: [] as string[]
}));
vi.mock('$app/server', () => ({ getRequestEvent: () => fake.event }));
vi.mock('@atcute/oauth-node-client', async (original) => ({
	...(await original<typeof import('@atcute/oauth-node-client')>()),
	OAuthClient: class {
		constructor(private options: OAuthClientOptions) {}
		async authorize({ scope, state }: AuthorizeOptions) {
			fake.requested = scope!.split(' ');
			const stateId = crypto.randomUUID();
			await this.options.stores.states.set(stateId, {
				userState: state,
				expiresAt: Date.now() + 60_000
			} as StoredState);
			return { stateId, url: new URL(`https://issuer.example/?state=${stateId}`) };
		}
		async callback() {
			const tokenSet = { scope: fake.grant };
			await this.options.stores.sessions.set(fake.did, { tokenSet } as StoredSession);
			const session = { did: fake.did, getTokenInfo: async () => tokenSet };
			Object.assign(fake.event.locals, { did: fake.did, session });
			return { session };
		}
	}
}));
const team = intake('did:plc:bbbbbbbbbbbbbbbbbbbbbbbb', '@team.example.com');
const ordinary = loginScope(false).split(' ');
let auth: ReturnType<typeof createAtprotoAuth>;
async function finish(flow: { url: string | null }, grant: string[], location = '/') {
	fake.grant = grant.join(' ');
	await expect(
		auth.handlers.callback({ ...fake.event, url: new URL(flow.url!) })
	).rejects.toMatchObject({ status: 303, location });
}

beforeEach(async () => {
	vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No network')));
	const jar = new Map<string, string>();
	fake.event = {
		locals: {},
		cookies: {
			get: (name: string) => jar.get(name),
			getAll: () => Array.from(jar, ([name, value]) => ({ name, value })),
			set: (name: string, value: string) => jar.set(name, value),
			delete: (name: string) => jar.delete(name)
		}
	} as unknown as RequestEvent;
	auth = createAtprotoAuth({
		origin: 'https://watch.example.com',
		cookieSecret: 'synthetic-only-cookie-secret-for-test',
		clientAssertionKey: '{}',
		...team.permissions(loginScope(true)),
		sessions: new MemoryStore()
	});
	await finish(await auth.api.startLogin({ handle: fake.did, scope: ordinary }), ordinary);
	expect(fake.requested).toEqual(ordinary);
});
afterEach(() => vi.unstubAllGlobals());

it('never asks during default login and never replays a declined report during a Bluesky upgrade', async () => {
	await auth.api.startLogin({ handle: fake.did });
	expect(fake.requested).not.toContain(team.scope);
	await finish(
		await auth.api.requestPermissions({ scope: team.scope }),
		ordinary,
		'/?error=permissions_missing'
	);
	expect(fake.requested).toEqual([...ordinary, team.scope]);
	await auth.api.requestPermissions({ scope: likeScope });
	expect(fake.requested).toEqual([...ordinary, likeScope]);
});

it('protects prior Watch and report grants, including during unrelated upgrades', async () => {
	await finish(
		await auth.api.requestPermissions({ scope: team.scope }),
		['atproto', team.scope],
		'/?error=auth_failed'
	);
	expect((await auth.api.getPermissions()).grantedScope).toEqual(ordinary);
	await finish(await auth.api.requestPermissions({ scope: team.scope }), [...ordinary, team.scope]);
	expect(await auth.api.requestPermissions({ scope: team.scope })).toEqual({ url: null });
	const next = await auth.api.requestPermissions({ scope: likeScope });
	expect(fake.requested).toEqual([...ordinary, team.scope, likeScope]);
	await finish(next, [...ordinary, likeScope], '/?error=auth_failed');
	expect((await auth.api.getPermissions()).grantedScope).toEqual([...ordinary, team.scope]);
});
