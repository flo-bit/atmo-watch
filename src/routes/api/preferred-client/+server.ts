import { json } from '@sveltejs/kit';
import { readPreferredClient } from '$lib/atproto/preferred-client.server';
import type { RequestHandler } from './$types';

const headers = { 'cache-control': 'private, no-store' };

/** Called only on a browser-cache miss; always reads the session's own account. */
export const GET: RequestHandler = async ({ locals }) => {
	if (!locals.did || !locals.client) {
		return json({ message: 'Not signed in' }, { status: 401, headers });
	}
	try {
		const value = await readPreferredClient(locals.client, locals.did, AbortSignal.timeout(5_000));
		return json({ did: locals.did, value }, { headers });
	} catch {
		return json({ message: 'Could not load your selection' }, { status: 502, headers });
	}
};
