/**
 * A plain click on a link to the page that is already loading. SvelteKit would
 * drop the navigation in progress and start the same one again, so a second
 * click while waiting only makes the wait longer.
 */
export function isRepeatedClick(event: MouseEvent, loading: URL | null | undefined) {
	if (!loading || event.defaultPrevented || event.button !== 0) return false;
	if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
	const target = event.composedPath()[0];
	const link = target instanceof Element ? target.closest('a[href]') : null;
	if (!(link instanceof HTMLAnchorElement)) return false;
	if (link.target && link.target !== '_self') return false;
	return link.href === loading.href;
}

/** The tabs of a profile: the page itself (Watched, Reviews, …) and the diary. */
const PROFILE_TAB_ROUTES = new Set(['/profile/[actor]', '/profile/[actor]/diary']);

/**
 * Whether the page is one of the viewer's own profile tabs. Links name profiles
 * by DID, but the address may also hold a handle; the profile's layout data has
 * the DID then.
 */
export function isOwnProfile(
	page: {
		route: { id: string | null };
		params: Partial<Record<string, string>>;
		data: { profile?: { did?: string } };
	},
	did: string | null
) {
	if (!did || !page.route.id || !PROFILE_TAB_ROUTES.has(page.route.id)) return false;
	return page.params.actor === did || page.data.profile?.did === did;
}
