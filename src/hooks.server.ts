import type { Handle } from '@sveltejs/kit';
import type { Database } from '@atmo-dev/contrail';
import { ensureInit } from '$lib/server/contrail/runtime';
import { restricted, takenDown } from '$lib/server/contrail/access';
import { atproto } from '$lib/atproto';
import { recordTiming, serverTimingHeader } from '$lib/server/timing';

export const handle: Handle = async ({ event, resolve }) => {
	const start = performance.now();
	const response = await atproto.handle({
		event,
		resolve: async (event, options) => {
			// Everything before resolve is restoring the OAuth session.
			recordTiming('session', performance.now() - start);
			// OAuth's own logout remains available. Do not silently downgrade authenticated
			// requests to anonymous reads or allow remote commands to run as a blocked DID.
			if (event.locals.did) {
				const db = event.platform?.env.DB;
				if (!db) return restricted(503);
				try {
					await ensureInit(db);
					if (await takenDown(db as unknown as Database, event.locals.did)) return restricted(403);
				} catch {
					return restricted(503);
				}
			}
			return resolve(event, options);
		}
	});
	try {
		// Layout data includes this viewer's grant status. Keep HTML and navigation data private.
		if (
			event.locals.did &&
			(event.isDataRequest || response.headers.get('content-type')?.startsWith('text/html'))
		) {
			response.headers.set('Cache-Control', 'private, no-store');
		}
		response.headers.append(
			'Server-Timing',
			serverTimingHeader(event.locals, performance.now() - start)
		);
	} catch {
		// Some responses (redirects from fetch, static assets) have immutable headers.
	}
	return response;
};
