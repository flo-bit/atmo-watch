import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAtprotoAuth } from '@svelte-atproto/oauth/server';

// Guards patches/@svelte-atproto__oauth@0.3.0.patch: the library makes an
// OAuth client per request, and without shared caches each one fetched the
// authorization server's metadata again.
const ISSUER = 'https://as.example';
const DID = 'did:plc:viewer';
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

describe('restoring sessions', () => {
	it('fetches the authorization server metadata once for many requests', async () => {
		const session = await storedSession();
		const sessions = new Map<string, unknown>([[DID, session]]);
		const store = {
			get: async (key: string) => sessions.get(key),
			set: async (key: string, value: unknown) => void sessions.set(key, value),
			delete: async (key: string) => void sessions.delete(key),
			clear: async () => sessions.clear()
		};
		const network = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(async () => Response.json(metadata));
		const auth = createAtprotoAuth({ cookieSecret: SECRET, scope: SCOPE, sessions: store });
		const cookies = new Map([
			['did', await sign(DID)],
			['scope', await sign(SCOPE)]
		]);

		for (let request = 0; request < 3; request++) {
			const locals = {} as App.Locals;
			await auth.handle({
				event: {
					url: new URL('http://127.0.0.1/'),
					request: new Request('http://127.0.0.1/'),
					cookies: { get: (name: string) => cookies.get(name), delete: () => {} },
					locals
				} as never,
				resolve: async () => new Response('ok')
			});
			expect(locals.did).toBe(DID);
		}

		const metadataFetches = network.mock.calls.filter(([input]) =>
			String(input instanceof Request ? input.url : input).endsWith(
				'/.well-known/oauth-authorization-server'
			)
		);
		expect(metadataFetches).toHaveLength(1);
	});
});
