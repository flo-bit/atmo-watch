import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAtprotoAuth } from '@svelte-atproto/oauth/server';
import { cloudflareD1Sessions } from '@svelte-atproto/oauth/server/stores/cloudflare';
import type { StoredSession } from '@atcute/oauth-node-client';
import { oauthDb } from '$lib/testing/oauth-db';

// Guard metadata cache sharing across requests. The library makes an
// OAuth client per request, and without shared caches each one fetched the
// authorization server's metadata again.
const ISSUER = 'https://as.example';
const DID = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const SECRET = 'test-cookie-secret';
const SCOPE = 'atproto';
const metadata = {
	issuer: ISSUER,
	authorization_endpoint: `${ISSUER}/oauth/authorize`,
	token_endpoint: `${ISSUER}/oauth/token`,
	revocation_endpoint: `${ISSUER}/oauth/revoke`,
	pushed_authorization_request_endpoint: `${ISSUER}/oauth/par`,
	require_pushed_authorization_requests: true,
	authorization_response_iss_parameter_supported: true,
	client_id_metadata_document_supported: true,
	scopes_supported: ['atproto'],
	response_types_supported: ['code'],
	response_modes_supported: ['query'],
	grant_types_supported: ['authorization_code', 'refresh_token'],
	code_challenge_methods_supported: ['S256'],
	token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
	token_endpoint_auth_signing_alg_values_supported: ['ES256'],
	dpop_signing_alg_values_supported: ['ES256'],
	jwks_uri: `${ISSUER}/oauth/jwks`,
	protected_resources: ['https://pds.example']
};

async function sign(value: string) {
	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(SECRET),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	const signature = new Uint8Array(
		await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value))
	);
	return `${value}.${Buffer.from(signature).toString('base64url')}`;
}

async function storedSession() {
	const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
		'sign'
	]);
	const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
	return {
		svelteAtprotoSessionId: 'generation',
		dpopKey: { kty, crv, x, y, d, alg: 'ES256' },
		authMethod: { method: 'none' },
		tokenSet: {
			iss: ISSUER,
			sub: DID,
			aud: 'https://pds.example',
			scope: SCOPE,
			access_token: 'access',
			refresh_token: 'refresh',
			token_type: 'DPoP',
			expires_at: Date.now() + 3_600_000
		}
	};
}

afterEach(() => vi.restoreAllMocks());

async function fixture(expired = false) {
	const session = await storedSession();
	if (expired) session.tokenSet.expires_at = Date.now() - 1;
	const db = oauthDb();
	await cloudflareD1Sessions(db).set(DID, session as StoredSession);
	const refresh = vi.fn(async () =>
		Response.json({
			sub: DID,
			scope: SCOPE,
			token_type: 'DPoP',
			access_token: 'next',
			refresh_token: 'next-refresh',
			expires_in: 3600
		})
	);
	const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
		const url = String(input instanceof Request ? input.url : input);
		if (url === `https://plc.directory/${encodeURIComponent(DID)}`)
			return Response.json({
				id: DID,
				service: [
					{
						id: '#atproto_pds',
						type: 'AtprotoPersonalDataServer',
						serviceEndpoint: 'https://pds.example'
					}
				]
			});
		if (url === 'https://pds.example/.well-known/oauth-protected-resource')
			return Response.json({
				resource: 'https://pds.example',
				authorization_servers: [ISSUER]
			});
		if (url === metadata.token_endpoint) return refresh();
		if (url.endsWith('/.well-known/oauth-authorization-server')) return Response.json(metadata);
		throw new Error('Unexpected request');
	});
	const worker = () =>
		createAtprotoAuth({ cookieSecret: SECRET, scope: SCOPE, sessions: cloudflareD1Sessions(db) });
	const auth = worker();
	const signed = await sign(
		JSON.stringify({
			version: 1,
			did: DID,
			sessionId: 'generation',
			expiresAt: Date.now() + 60_000
		})
	);
	const legacyScope = await sign(SCOPE);
	const restore = async (server = auth, cookie = signed) => {
		const cookies = new Map([['did', cookie]]);
		if (!expired) cookies.set('scope', legacyScope);
		const locals = {} as App.Locals;
		await server.handle({
			event: {
				url: new URL('http://127.0.0.1/'),
				request: new Request('http://127.0.0.1/'),
				cookies: {
					get: (name: string) => cookies.get(name),
					delete: (name: string) => cookies.delete(name),
					serialize: () => ''
				},
				locals
			} as never,
			resolve: async () => new Response('ok')
		});
		return { did: locals.did, cookie: cookies.has('did'), legacy: cookies.has('scope') };
	};
	return { network, refresh, restore, worker };
}

describe('restoring sessions', () => {
	it('rejects a signed legacy DID-only cookie without reviving or deleting the current session', async () => {
		const { restore, network } = await fixture();
		expect(await restore(undefined, await sign(DID))).toEqual({
			did: null,
			cookie: false,
			legacy: false
		});
		expect(network).not.toHaveBeenCalled();
		expect(await restore()).toMatchObject({ did: DID, cookie: true });
	});
	it('refreshes once for parallel requests across independent Workers on the same primary', async () => {
		const { restore, refresh, worker } = await fixture(true);
		const viewers = await Promise.all([restore(), restore(), restore(worker())]);
		expect(refresh).toHaveBeenCalledTimes(1);
		for (const viewer of viewers) expect(viewer).toMatchObject({ did: DID, cookie: true });
	});
	it('keeps the cookie across temporary failures', async () => {
		const { restore, refresh } = await fixture(true);
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		refresh.mockRejectedValueOnce(new Error('offline'));
		expect(await restore()).toMatchObject({ did: null, cookie: true });
		expect(await restore()).toMatchObject({ did: DID, cookie: true });
	});
	it('clears a revoked login', async () => {
		const revoked = await fixture(true);
		revoked.refresh.mockResolvedValueOnce(
			Response.json({ error: 'invalid_grant' }, { status: 400 })
		);
		expect(await revoked.restore()).toMatchObject({ did: null, cookie: false });
	});
	it('migrates the old scope cookie and fetches server metadata once for many requests', async () => {
		const { restore, network } = await fixture();
		for (let request = 0; request < 3; request++) {
			expect(await restore()).toEqual({ did: DID, cookie: true, legacy: false });
		}

		const metadataFetches = network.mock.calls.filter(([input]) =>
			String(input instanceof Request ? input.url : input).endsWith(
				'/.well-known/oauth-authorization-server'
			)
		);
		expect(metadataFetches).toHaveLength(1);
	});
});
