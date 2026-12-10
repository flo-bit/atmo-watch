import { loadProfileRoute } from '$lib/profile-route.server';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ params }) => ({
	profile: await loadProfileRoute(params.actor)
});
