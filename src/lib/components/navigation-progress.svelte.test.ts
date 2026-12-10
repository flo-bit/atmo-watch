import { page } from 'vitest/browser';
import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import NavigationProgress from './NavigationProgress.svelte';
import { isRepeatedClick } from '$lib/navigation';
import '../../routes/layout.css';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it('shows a bar only once a navigation takes longer than the delay', async () => {
	const screen = render(NavigationProgress, { active: true, delay: 50 });
	expect(page.getByRole('progressbar').query()).toBeNull();
	await expect.element(page.getByRole('progressbar', { name: 'Loading page' })).toBeVisible();

	await screen.rerender({ active: false, delay: 50 });
	await expect.element(page.getByRole('progressbar')).not.toBeInTheDocument();
});

it('never shows for a navigation that ends before the delay', async () => {
	const screen = render(NavigationProgress, { active: true, delay: 100 });
	await wait(20);
	await screen.rerender({ active: false, delay: 100 });
	await wait(150);
	expect(page.getByRole('progressbar').query()).toBeNull();
});

/** Whether a click on `element` counts as repeated, checked while it is dispatched. */
function repeated(element: HTMLElement, loading: URL | null, init: MouseEventInit = {}) {
	let result: boolean | undefined;
	const check = (event: MouseEvent) => {
		result = isRepeatedClick(event, loading);
		// Keep the test page where it is.
		event.preventDefault();
	};
	window.addEventListener('click', check, { capture: true, once: true });
	element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
	return result;
}

it('recognizes a second click on the link that is already loading', () => {
	document.body.innerHTML =
		'<a id="same" href="/movie/2"><span>Ariel</span></a><a id="other" href="/movie/3">Other</a><a id="tab" href="/movie/2" target="_blank">New tab</a>';
	const loading = new URL('/movie/2', location.href);
	const inner = document.querySelector<HTMLElement>('#same span')!;

	expect(repeated(inner, loading)).toBe(true);
	expect(repeated(document.getElementById('other')!, loading)).toBe(false);
	expect(repeated(document.getElementById('tab')!, loading)).toBe(false);
	expect(repeated(inner, loading, { metaKey: true })).toBe(false);
	expect(repeated(inner, null)).toBe(false);
});
