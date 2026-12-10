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
