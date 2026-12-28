import type { Handle } from '@sveltejs/kit';
import type { Database } from '@atmo-dev/contrail';
import { ensureInit } from '$lib/server/contrail/runtime';
import { restricted, takenDown } from '$lib/server/contrail/access';
import { atproto } from '$lib/atproto';
import { recordTiming, serverTimingHeader } from '$lib/server/timing';

export const handle: Handle = async ({ event, resolve }) => {
	// Watch signs in only through oauthLogin, which selects ordinary scopes server-side.
	// The SDK's generic login endpoint otherwise defaults to the full metadata scope.
	if (event.url?.pathname === '/oauth/login' && event.request.method === 'POST') {
		return new Response(null, { status: 404 });
	}
	const start = performance.now();
	let response = await atproto.handle({
		event,
		resolve: async (event, options) => {
			// Everything before resolve is restoring the OAuth session.
			recordTiming('session', performance.now() - start);
			// OAuth's own logout remains available. Do not silently downgrade authenticated
			// requests to anonymous reads or allow remote commands to run as a blocked DID.
			if (event.locals.did) {
				const refuse = (status: 403 | 503) => {
					if (event.route?.id !== '/api/reports' || event.request.method !== 'POST')
						return restricted(status);
					// Only this hook can assert the endpoint never ran. A generic edge 503 cannot.
					return new Response(null, {
						status,
						headers: { 'cache-control': 'private, no-store', 'x-watch-report': 'not-dispatched' }
					});
				};
				const db = event.platform?.env.DB;
				if (!db) return refuse(503);
				try {
					await ensureInit(db);
					if (await takenDown(db as unknown as Database, event.locals.did)) return refuse(403);
				} catch {
					return refuse(503);
				}
			}
			return resolve(event, options);
		}
	});
	// Layout data includes this viewer's grant status. Never silently skip this on immutable headers.
	if (
		event.locals.did &&
		(event.isDataRequest || response.headers.get('content-type')?.startsWith('text/html'))
	) {
		response = new Response(response.body, response);
		response.headers.set('Cache-Control', 'private, no-store');
	}
	try {
		response.headers.append(
			'Server-Timing',
			serverTimingHeader(event.locals, performance.now() - start)
		);
	} catch {
		// Some responses (redirects from fetch, static assets) have immutable headers.
	}
	return response;
};
