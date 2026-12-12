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

export const load: LayoutServerLoad = async ({ cookies, locals }) => ({
	did: locals.did,
	// The same cached lookup as profile pages and the home page's greeting.
	avatarUrl: locals.did
		? await timed('avatar', () => getViewerAvatar(locals.did!, wroteRecently(cookies), locals))
		: undefined
});
