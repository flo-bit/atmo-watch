import { page } from 'vitest/browser';
import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import Profile from './+page.svelte';
import '../../layout.css';

const DID = 'did:plc:person';

it('keeps the tab bar from scrolling vertically on a phone', async () => {
	await page.viewport(390, 844);
	render(Profile, {
		data: {
			did: null,
			avatarUrl: undefined,
			profile: { did: DID, handle: 'person.test', displayName: 'Person' },
			tab: 'reviews',
			sort: 'date',
			page: 1,
			isOwnProfile: false,
			favorites: [],
			stats: { watched: 3, watchedThisYear: 1, lists: 0 },
			films: null,
			reviews: { reviews: [], cursor: null },
			watchlist: null,
			liked: null,
			lists: []
		} as never
	});

	const tabs = page.getByRole('navigation', { name: 'Profile sections' });
	await expect.element(tabs).toBeVisible();
	const nav = tabs.element() as HTMLElement;
	// overflow-x-auto makes the bar a scroll container in both directions.
	expect(nav.scrollHeight).toBe(nav.clientHeight);
	// The active tab's underline still covers the bar's bottom line.
	const active = page.getByRole('link', { name: 'Reviews', exact: true }).element();
	expect(active.getBoundingClientRect().bottom).toBe(nav.getBoundingClientRect().bottom);
});
