import type { PageServerLoad } from './$types';
import { getCommunityReviews, getPopularThisWeek } from '$lib/home.server';
import { loadFriends, loadViewerHome } from '$lib/home-signed-in.server';
import { getHomePage } from '$lib/tmdb.server';
import { wroteRecently } from '$lib/server/fresh';
import { timed } from '$lib/server/timing';

export const load: PageServerLoad = async ({ cookies, locals }) => {
	// Shared caches, unless the viewer just wrote something.
	const fresh = Boolean(locals.did) && wroteRecently(cookies);
	// Not awaited: friends' activity streams in after the rest of the page.
	const friends = locals.did
		? timed('friends', () => loadFriends(locals.did!, locals.client))
		: null;
	const [homePage, popularThisWeek, recentReviews, viewer] = await Promise.all([
		timed('tmdb', getHomePage),
		timed('trending', getPopularThisWeek),
		timed('reviews', () => getCommunityReviews(locals.did, fresh)),
		locals.did ? timed('viewer', () => loadViewerHome(locals.did!, fresh)) : null
	]);

	return { ...homePage, popularThisWeek, recentReviews, viewer, friends };
};
