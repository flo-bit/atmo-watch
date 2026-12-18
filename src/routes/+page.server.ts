import type { PageServerLoad } from './$types';
import { publisher } from '$lib/server/mentions';
import { getCommunityReviews, getPopularThisWeek } from '$lib/home.server';
import { loadFriends, loadViewerHome } from '$lib/home-signed-in.server';
import { wroteRecently } from '$lib/server/fresh';
import { afterThisTask, timed } from '$lib/server/timing';

export const load: PageServerLoad = async ({ cookies, locals, platform }) => {
	// Shared caches, unless the viewer just wrote something.
	const fresh = Boolean(locals.did) && wroteRecently(cookies);
	// Neither home view uses the old top-rated carousel or theaters. Don't fetch
	// twenty full title pages (and their ratings) or ship them for hydration.
	const [popularThisWeek, recentReviews, viewer] = await Promise.all([
		timed('trending', () => getPopularThisWeek(platform?.context)),
		timed('reviews', () => getCommunityReviews(locals.did, fresh)),
		locals.did ? timed('viewer', () => loadViewerHome(locals.did!, fresh, locals)) : null
	]);
	// Not awaited: friends' activity streams in after the rest of the page. Started
	// only now, and after the response is on its way, so its queries (over up to
	// 2,500 people) do not hold up the page's own in D1.
	const friends = locals.did
		? timed('friends', async () => {
				await afterThisTask();
				return publisher()
					? loadFriends(locals.did!, locals.client, true)
					: loadFriends(locals.did!, locals.client);
			})
		: null;

	return { popularThisWeek, recentReviews, viewer, friends };
};
