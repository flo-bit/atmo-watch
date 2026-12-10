import type { PageServerLoad } from './$types';
import { getCommunityReviews, getPopularThisWeek } from '$lib/home.server';
import { loadFriends, loadViewerHome } from '$lib/home-signed-in.server';
import { getHomePage } from '$lib/tmdb.server';
import { wroteRecently } from '$lib/server/fresh';
import { afterThisTask, timed } from '$lib/server/timing';

export const load: PageServerLoad = async ({ cookies, locals }) => {
	// Shared caches, unless the viewer just wrote something.
	const fresh = Boolean(locals.did) && wroteRecently(cookies);
	const [homePage, popularThisWeek, recentReviews, viewer] = await Promise.all([
		timed('tmdb', getHomePage),
		timed('trending', getPopularThisWeek),
		timed('reviews', () => getCommunityReviews(locals.did, fresh)),
		locals.did ? timed('viewer', () => loadViewerHome(locals.did!, fresh)) : null
	]);
	// Not awaited: friends' activity streams in after the rest of the page. Started
	// only now, and after the response is on its way, so its queries (over up to
	// 2,500 people) do not hold up the page's own in D1.
	const friends = locals.did
		? timed('friends', async () => {
				await afterThisTask();
				return loadFriends(locals.did!, locals.client);
			})
		: null;

	return { ...homePage, popularThisWeek, recentReviews, viewer, friends };
};
