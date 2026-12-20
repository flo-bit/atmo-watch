import { publisher } from '$lib/server/mentions';
import { reportAccess } from '$lib/reporting/policy.server';
import type { Did } from '@atcute/lexicons';
import { getCachedActorProfile } from '$lib/profiles.server';
import { wroteRecently } from '$lib/server/fresh';
import { timed } from '$lib/server/timing';
import type { LayoutServerLoad } from './$types';

async function getViewerAvatar(did: Did, fresh: boolean, locals: App.Locals) {
	try {
		return (await getCachedActorProfile(did, fresh, locals))?.avatarUrl;
	} catch (cause) {
		console.error('Could not load viewer avatar from Contrail', cause);
		return undefined;
	}
}

export const load: LayoutServerLoad = async ({ cookies, locals, url }) => {
	// Locals aren't a tracked dependency. Include the viewer in the existing navigation
	// request instead of reusing the first page's login until a hard reload.
	void url.pathname;
	const reporting = await reportAccess(url.origin, locals.did);
	return {
		did: locals.did,
		...(reporting ? { reporting } : {}),
		...(publisher() ? { bluesky: true } : {}),
		// The same cached lookup as profile pages and the home page's greeting.
		avatarUrl: locals.did
			? await timed('avatar', () => getViewerAvatar(locals.did!, wroteRecently(cookies), locals))
			: undefined
	};
};
