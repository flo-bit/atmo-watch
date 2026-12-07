import type { PageServerLoad } from './$types';
import { getCommunityReviews, getPopularThisWeek } from '$lib/home.server';
import { loadFriends, loadViewerHome } from '$lib/home-signed-in.server';
import { getHomePage } from '$lib/tmdb.server';

export const load: PageServerLoad = async ({ locals }) => {
	// Not awaited: friends' activity streams in after the rest of the page.
	const friends = locals.did ? loadFriends(locals.did, locals.client) : null;
	const [homePage, popularThisWeek, recentReviews, viewer] = await Promise.all([
		getHomePage(),
		getPopularThisWeek(),
		getCommunityReviews(locals.did),
		locals.did ? loadViewerHome(locals.did) : null
	]);

	return { ...homePage, popularThisWeek, recentReviews, viewer, friends };
};
