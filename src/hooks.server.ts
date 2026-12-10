import type { Handle } from '@sveltejs/kit';
import { atproto } from '$lib/atproto';
import { recordTiming, serverTimingHeader } from '$lib/server/timing';

export const handle: Handle = async ({ event, resolve }) => {
	const start = performance.now();
	const response = await atproto.handle({
		event,
		resolve: (event, options) => {
			// Everything before resolve is restoring the OAuth session.
			recordTiming('session', performance.now() - start);
			return resolve(event, options);
		}
	});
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
