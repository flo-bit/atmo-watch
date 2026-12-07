import type { PageServerLoad } from './$types';
import { getCommunityReviews, getPopularThisWeek } from '$lib/home.server';
import { getHomePage } from '$lib/tmdb.server';

export const load: PageServerLoad = async ({ locals }) => {
	const [homePage, popularThisWeek, recentReviews] = await Promise.all([
		getHomePage(),
		getPopularThisWeek(),
		getCommunityReviews(locals.did)
	]);

	return { ...homePage, popularThisWeek, recentReviews };
};
