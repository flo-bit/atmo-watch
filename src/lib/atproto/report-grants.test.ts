import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { createAtprotoAuth } from '@svelte-atproto/oauth/server';
import {
	cloudflareD1Sessions,
	d1SessionSchema,
	D1SessionSchemaError,
	type D1DatabaseLike
} from '@svelte-atproto/oauth/server/stores/cloudflare';
import {
	MemoryStore,
	type AuthorizeOptions,
	type OAuthClientOptions,
	type StoredSession,
	type StoredState
} from '@atcute/oauth-node-client';
import { intake } from '@atmo-dev/reporting';
import { migration, oauthDb } from '$lib/testing/oauth-db';
import { loginScope } from './login-scopes';
import { likeScope, replyScope } from '$lib/bluesky';

// Only the issuer exchange is synthetic. The SDK handles signed cookies, history, callbacks,
// exact replay and the D1 coordinated store. Each worker has its own SDK and store instance.
const fake = vi.hoisted(() => ({
	did: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa' as const,
	event: {} as RequestEvent,
	grants: new Map<string, string>(),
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
		async callback(params: URLSearchParams) {
			const id = params.get('state')!;
			const tokenSet = {
				iss: 'https://issuer.example',
				scope: fake.grants.get(id)!,
				access_token: `synthetic-${id}`,
				refresh_token: `synthetic-refresh-${id}`
			};
			await this.options.stores.sessions.set(fake.did, { tokenSet } as StoredSession);
			const session = { did: fake.did, getTokenInfo: async () => tokenSet };
			Object.assign(fake.event.locals, { did: fake.did, session });
			return { session };
		}
	}
}));
const team = intake('did:plc:bbbbbbbbbbbbbbbbbbbbbbbb', '@team.example.com');
const ordinary = loginScope(false).split(' ');
let db: D1DatabaseLike;
let states: MemoryStore<string, StoredState>;
function worker() {
	return createAtprotoAuth({
		origin: 'https://watch.example.com',
		cookieSecret: 'synthetic-only-cookie-secret-for-test',
		clientAssertionKey: '{}',
		...team.permissions(loginScope(true)),
		sessions: cloudflareD1Sessions(db),
		states
	});
}
let auth: ReturnType<typeof worker>;
async function callback(flow: { url: string | null }, grant: string[], server = auth) {
	const url = new URL(flow.url!);
	fake.grants.set(url.searchParams.get('state')!, grant.join(' '));
	try {
		await server.handlers.callback({ ...fake.event, url });
		throw new Error('Expected callback redirect');
	} catch (redirect) {
		expect(redirect).toMatchObject({ status: 303 });
		return (redirect as { location: string }).location;
	}
}
async function finish(flow: { url: string | null }, grant: string[], location = '/') {
	expect(await callback(flow, grant)).toBe(location);
}
const stored = () => cloudflareD1Sessions(db).get(fake.did);

beforeEach(async () => {
	vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No network')));
	fake.grants.clear();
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
	db = oauthDb();
	states = new MemoryStore();
	auth = worker();
	await finish(await auth.api.startLogin({ handle: fake.did, scope: ordinary }), ordinary);
	expect(fake.requested).toEqual(ordinary);
});
afterEach(() => {
	expect(fetch).not.toHaveBeenCalled();
	vi.unstubAllGlobals();
});

it('pins the isolated migration to the SDK and refuses replicas or a missing schema', async () => {
	expect(migration).toBe(d1SessionSchema());
	const replica = { ...db, getBookmark: () => 'stale' };
	expect(() => cloudflareD1Sessions(replica)).toThrow(/primary/);
	await expect(cloudflareD1Sessions(oauthDb('')).get(fake.did)).rejects.toBeInstanceOf(
		D1SessionSchemaError
	);
});

it('never asks during default login and never replays a declined report during a Bluesky upgrade', async () => {
	await auth.api.startLogin({ handle: fake.did });
	expect(fake.requested).not.toContain(team.scope);
	await finish(
		await auth.api.requestPermissions({ scope: team.scope }),
		ordinary,
		'/?error=permissions_missing'
	);
	expect(fake.requested).toEqual([...ordinary, team.scope]);
	await worker().api.requestPermissions({ scope: likeScope });
	expect(fake.requested).toEqual([...ordinary, likeScope]);
});

it('rolls back reduced grants without changing tokens, scope history or login generation', async () => {
	const before = await stored();
	await finish(
		await auth.api.requestPermissions({ scope: team.scope }),
		['atproto', team.scope],
		'/?error=auth_failed'
	);
	expect(await stored()).toEqual(before);
	await finish(await auth.api.requestPermissions({ scope: team.scope }), [...ordinary, team.scope]);
	const granted = await stored();
	expect(await worker().api.requestPermissions({ scope: team.scope })).toEqual({ url: null });
	const next = await worker().api.requestPermissions({ scope: likeScope });
	expect(fake.requested).toEqual([...ordinary, team.scope, likeScope]);
	await finish(next, [...ordinary, likeScope], '/?error=auth_failed');
	expect(await stored()).toEqual(granted);
});

it('preserves both existing Bluesky write grants when reporting is added or declined', async () => {
	const interactive = loginScope(true).split(' ');
	await finish(await auth.api.startLogin({ handle: fake.did, scope: interactive }), interactive);
	const previous = await stored();
	const partial = await worker().api.requestPermissions({ scope: team.scope });
	expect(fake.requested).toEqual([...interactive, team.scope]);
	await finish(partial, [...ordinary, team.scope], '/?error=auth_failed');
	expect(await stored()).toEqual(previous);
	const denied = await worker().api.requestPermissions({ scope: team.scope });
	await finish(denied, interactive, '/?error=permissions_missing');
	expect((await stored())?.tokenSet.scope).toBe(interactive.join(' '));
	const approved = await worker().api.requestPermissions({ scope: team.scope });
	await finish(approved, [...interactive, team.scope]);
	expect((await stored())?.tokenSet.scope).toBe([...interactive, team.scope].join(' '));
});

it('rejects a stale second callback, then replays all existing grants across Workers', async () => {
	const other = worker();
	const stale = await other.api.requestPermissions({ scope: likeScope });
	await finish(await auth.api.requestPermissions({ scope: team.scope }), [...ordinary, team.scope]);
	const committed = await stored();
	expect(await callback(stale, [...ordinary, likeScope], other)).toBe('/?error=auth_failed');
	expect(await stored()).toEqual(committed);
	const next = await other.api.requestPermissions({ scope: likeScope });
	expect(fake.requested).toEqual([...ordinary, team.scope, likeScope]);
	await finish(next, fake.requested);
	// The same metadata and replay policy must remain in place on an intake-off rollback.
	const rollback = worker();
	const reply = await rollback.api.requestPermissions({ scope: replyScope });
	expect(fake.requested).toEqual([...ordinary, team.scope, likeScope, replyScope]);
	expect(await callback(reply, fake.requested, rollback)).toBe('/');
	expect((await stored())?.tokenSet.scope).toBe(fake.requested.join(' '));
});

it('serializes competing upgrades, preserving the winner until an explicit fresh upgrade', async () => {
	const other = worker();
	const report = await auth.api.requestPermissions({ scope: team.scope });
	const like = await other.api.requestPermissions({ scope: likeScope });
	const outcomes = await Promise.all([
		callback(report, [...ordinary, team.scope]),
		callback(like, [...ordinary, likeScope], other)
	]);
	expect(outcomes.slice().sort()).toEqual(['/', '/?error=auth_failed']);
	const [won, missing] = outcomes[0] === '/' ? [team.scope, likeScope] : [likeScope, team.scope];
	expect((await stored())?.tokenSet.scope).toBe([...ordinary, won].join(' '));
	const fresh = await worker().api.requestPermissions({ scope: missing });
	expect(fake.requested).toEqual([...ordinary, won, missing]);
	await finish(fresh, fake.requested);
	expect((await stored())?.tokenSet.scope).toBe(fake.requested.join(' '));
});

it('fences out a paused callback after another Worker takes its expired lease', async () => {
	const other = worker();
	const report = await auth.api.requestPermissions({ scope: team.scope });
	const like = await other.api.requestPermissions({ scope: likeScope });
	const batch = db.batch.bind(db);
	let winner: string | undefined;
	// Pause immediately before the conditional commit on this in-memory primary. Advance
	// the lease past expiry rather than sleeping, then let a competing callback commit.
	vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
		await db
			.prepare('UPDATE oauth_sessions SET lease_expires_at = 0 WHERE did = ?1')
			.bind(fake.did)
			.all();
		winner = await callback(report, [...ordinary, team.scope], other);
		return batch(statements);
	});
	expect(await callback(like, [...ordinary, likeScope])).toBe('/?error=auth_failed');
	expect(winner).toBe('/');
	expect((await stored())?.tokenSet.scope).toBe([...ordinary, team.scope].join(' '));
});

it('does not let a callback from before a fresh login replace that login', async () => {
	const old = await auth.api.requestPermissions({ scope: team.scope });
	await finish(await auth.api.startLogin({ handle: fake.did, scope: ordinary }), ordinary);
	const current = await stored();
	await finish(old, [...ordinary, team.scope], '/?error=auth_failed');
	expect(await stored()).toEqual(current);
});
