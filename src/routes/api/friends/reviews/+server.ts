import { json } from '@sveltejs/kit';
import { loadMoreFriendReviews } from '$lib/home-signed-in.server';
import type { RequestHandler } from './$types';

const MAX_CURSOR_LENGTH = 2_048;
const PRIVATE = { 'cache-control': 'private, no-store' };

/** More of `/friends/reviews`. Per viewer, so never cached publicly. */
export const GET: RequestHandler = async ({ url, locals }) => {
	if (!locals.did || !locals.client) {
		return json({ message: 'Not signed in' }, { status: 401, headers: PRIVATE });
	}
	const cursor = url.searchParams.get('cursor');
	if (!cursor || cursor.length > MAX_CURSOR_LENGTH) {
		return json({ message: 'Invalid review cursor' }, { status: 400, headers: PRIVATE });
	}

	try {
		return json(await loadMoreFriendReviews(locals.did, locals.client, cursor), {
			headers: PRIVATE
		});
	} catch (cause) {
		console.error("Could not load more friends' reviews", cause);
		return json({ message: 'Could not load more reviews' }, { status: 502, headers: PRIVATE });
	}
};
