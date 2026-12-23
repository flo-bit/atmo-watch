// Side-effect: loads `com.atproto.*` lexicon types into the atcute Client.
import '@atcute/atproto';
import { createAtprotoAuth } from '@svelte-atproto/oauth/server';
import { cloudflareD1Sessions, cloudflareKV } from '@svelte-atproto/oauth/server/stores/cloudflare';
import { building } from '$app/environment';
import { env } from '$env/dynamic/private';

import { publisher } from '$lib/server/mentions';
import { atmo } from '@atmo-dev/reporting';
import { loginScope } from './login-scopes';

const bluesky = Boolean(publisher());
export function requestedLoginScope(interact = false) {
	return loginScope(bluesky && interact);
}

// To enable signup, add: signupPDS: 'https://your-pds.example/'
export const atproto = createAtprotoAuth({
	origin: env.ORIGIN,
	// Cloudflare runtime secrets are unavailable while SvelteKit analyses the build.
	cookieSecret: env.COOKIE_SECRET || (building ? 'build-only-cookie-secret' : undefined),
	clientAssertionKey: env.CLIENT_ASSERTION_KEY,
	// Metadata declares the maximum; each sign-in supplies its own selection.
	...atmo.permissions(requestedLoginScope(true)),
	// Keep the SDK's coordinated store intact. Its primary reads and fenced per-DID
	// leases protect both callback replacement and refresh across Worker isolates.
	sessions: cloudflareD1Sessions('OAUTH_DB'),
	states: cloudflareKV('OAUTH_STATES', { ttl: 600 })
});
