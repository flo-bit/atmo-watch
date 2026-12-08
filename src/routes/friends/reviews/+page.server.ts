import { loadFriendReviewsPage } from '$lib/home-signed-in.server';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, setHeaders }) => {
	// Personal: who the viewer follows. Never in a shared cache.
	setHeaders({ 'cache-control': 'private, no-store' });
	// Not awaited: reading a large follow list can take a few seconds.
	return { reviews: locals.did ? loadFriendReviewsPage(locals.did, locals.client) : null };
};
