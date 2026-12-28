#!/usr/bin/env node
/**
 * Signs the benchmark viewer in on the LOCAL dev server, without a real PDS:
 * stores a fake OAuth session in the local `OAUTH_DB` D1, writes the
 * cookie for `navigation.ts --cookie` to `.wrangler/bench-cookie.txt`, and
 * serves the viewer's follows from a mock PDS until stopped. The mock answers like a distant PDS: `--latency`
 * per request, and a DPoP nonce to fetch first.
 *
 *   node scripts/bench/signed-in.ts [--port 5299] [--latency 120]
 *
 * Restoring the session still fetches bsky.social's OAuth metadata, as in
 * production. Only for `pnpm dev` without COOKIE_SECRET (the library's dev secret).
 */
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import type { StoredSession } from '@atcute/oauth-node-client';
import { parseArgs } from 'node:util';
import { getPlatformProxy } from 'wrangler';
import { VIEWER, viewerFollows } from './accounts.ts';

const { values: args } = parseArgs({
	options: {
		port: { type: 'string', default: '5299' },
		latency: { type: 'string', default: '120' }
	}
});
const port = Number(args.port);
const latency = Number(args.latency);
const DEV_COOKIE_SECRET = 'dev-cookie-secret-not-for-production';
const SCOPE =
	'atproto repo:social.popfeed.feed.review repo:social.popfeed.feed.comment repo:social.popfeed.feed.like repo:social.popfeed.feed.list repo:social.popfeed.feed.listItem repo:watch.atmo.alpha.video repo:social.popfeed.actor.profile blob:*/*';

const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
	'sign',
	'verify'
]);
const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
const sessionId = crypto.randomUUID();
const session = {
	svelteAtprotoSessionId: sessionId,
	svelteAtproto: { version: 1, requestedScope: SCOPE.split(' ') },
	dpopKey: { kty, crv, x, y, d, alg: 'ES256' },
	authMethod: { method: 'none' },
	tokenSet: {
		iss: 'https://bsky.social',
		sub: VIEWER,
		aud: `http://127.0.0.1:${port}`,
		scope: SCOPE,
		access_token: 'bench-access',
		refresh_token: 'bench-refresh',
		token_type: 'DPoP',
		expires_at: Date.now() + 365 * 86_400_000
	}
};

// Node has no SvelteKit request. Stub only the adapter's virtual imports while loading
// it, then use the SDK with the local binding directly, never raw session table writes.
const hooks = registerHooks({
	resolve(specifier, context, next) {
		if (specifier === '$app/env' || specifier === '$app/server') {
			return {
				shortCircuit: true,
				url: 'data:text/javascript,export const dev=true,building=false,getRequestEvent=()=>undefined'
			};
		}
		return next(specifier, context);
	}
});
const { cloudflareD1Sessions, d1SessionSchema } =
	await import('@svelte-atproto/oauth/server/stores/cloudflare').finally(() => hooks.deregister());
const { env, dispose } = await getPlatformProxy<{ OAUTH_DB: D1Database }>({
	remoteBindings: false
} as Parameters<typeof getPlatformProxy>[0]);
try {
	await env.OAUTH_DB.prepare(d1SessionSchema()).run();
	await cloudflareD1Sessions(env.OAUTH_DB).set(VIEWER, session as StoredSession);
} finally {
	await dispose();
}

const hmac = await crypto.subtle.importKey(
	'raw',
	new TextEncoder().encode(DEV_COOKIE_SECRET),
	{ name: 'HMAC', hash: 'SHA-256' },
	false,
	['sign']
);
async function signed(value: string) {
	const signature = await crypto.subtle.sign('HMAC', hmac, new TextEncoder().encode(value));
	return encodeURIComponent(`${value}.${Buffer.from(signature).toString('base64url')}`);
}
const COOKIE_FILE = '.wrangler/bench-cookie.txt';
const identity = JSON.stringify({
	version: 1,
	did: VIEWER,
	sessionId,
	expiresAt: Date.now() + 3_600_000
});
writeFileSync(COOKIE_FILE, `did=${await signed(identity)}`);
console.error(`Signed in as ${VIEWER}; cookie in ${COOKIE_FILE}`);

const follows = viewerFollows();
const nonce = `bench-${Date.now()}`;
let pages = 0;
createServer((request, response) => {
	const url = new URL(request.url ?? '/', 'http://localhost');
	setTimeout(() => {
		const proof = request.headers.dpop;
		const claims =
			typeof proof === 'string'
				? JSON.parse(Buffer.from(proof.split('.')[1], 'base64url').toString())
				: null;
		if (claims && claims.nonce !== nonce) {
			response.writeHead(401, {
				'WWW-Authenticate': 'DPoP error="use_dpop_nonce"',
				'DPoP-Nonce': nonce,
				'Content-Type': 'application/json'
			});
			response.end(JSON.stringify({ error: 'use_dpop_nonce' }));
			return;
		}
		if (
			url.pathname === '/xrpc/com.atproto.repo.listRecords' &&
			url.searchParams.get('repo') === VIEWER &&
			url.searchParams.get('collection') === 'app.bsky.graph.follow'
		) {
			const limit = Number(url.searchParams.get('limit') ?? 50);
			const start = Number(url.searchParams.get('cursor') ?? 0);
			const records = follows.slice(start, start + limit).map((subject, index) => ({
				uri: `at://${VIEWER}/app.bsky.graph.follow/bench${start + index}`,
				cid: `bafybench${start + index}`,
				value: { $type: 'app.bsky.graph.follow', subject, createdAt: '2026-01-01T00:00:00.000Z' }
			}));
			const next = start + limit < follows.length ? String(start + limit) : undefined;
			if (++pages % 25 === 0) console.error(`${pages} follow pages served`);
			response.writeHead(200, { 'Content-Type': 'application/json', 'DPoP-Nonce': nonce });
			response.end(JSON.stringify({ records, ...(next ? { cursor: next } : {}) }));
			return;
		}
		response.writeHead(404, { 'Content-Type': 'application/json' });
		response.end(JSON.stringify({ error: 'NotFound' }));
	}, latency);
}).listen(port, '127.0.0.1', () =>
	console.error(`Mock PDS on http://127.0.0.1:${port} (${latency} ms per request)`)
);
