import { page } from 'vitest/browser';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import Profile from './+page.svelte';
import '../../layout.css';

const DID = 'did:plc:person';
const client = vi.hoisted(() => ({ current: null as { client: 'mu' } | null }));
vi.mock('$lib/atproto/preferred-client.svelte', () => ({ preferredClient: client }));
beforeEach(() => {
	client.current = null;
});

it.each([false, true])(
	'keeps the tab bar stable and uses the viewer’s app (mu: %s)',
	async (mu) => {
		if (mu) client.current = { client: 'mu' };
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

		const external = page.getByRole('link', { name: mu ? 'View on mu' : 'View on Bluesky' });
		await expect.element(external).toHaveAttribute('target', '_blank');
		await expect
			.element(external)
			.toHaveAttribute('href', `https://${mu ? 'mu.social' : 'bsky.app'}/profile/${DID}`);
		expect(external.element().getBoundingClientRect().width).toBe(36);
		const tabs = page.getByRole('navigation', { name: 'Profile sections' });
		await expect.element(tabs).toBeVisible();
		const nav = tabs.element() as HTMLElement;
		// overflow-x-auto makes the bar a scroll container in both directions.
		expect(nav.scrollHeight).toBe(nav.clientHeight);
		// The active tab's underline still covers the bar's bottom line.
		const active = page.getByRole('link', { name: 'Reviews', exact: true }).element();
		expect(active.getBoundingClientRect().bottom).toBe(nav.getBoundingClientRect().bottom);
	}
);

it('omits the repeated native byline but keeps rating, spoiler, date and actions on a profile', async () => {
	render(Profile, {
		data: {
			did: null,
			profile: { did: DID, handle: 'person.test', displayName: 'Person' },
			tab: 'reviews',
			sort: 'date',
			page: 1,
			isOwnProfile: false,
			favorites: [],
			stats: { watched: 1, watchedThisYear: 1, lists: 0 },
			films: null,
			watchlist: null,
			liked: null,
			lists: [],
			reviews: {
				cursor: 'older',
				reviews: [
					{
						uri: `at://${DID}/social.popfeed.feed.review/abc`,
						author: { did: DID, handle: 'person.test', displayName: 'Person' },
						media: { creativeWorkType: 'movie', tmdbId: 603, title: 'The Matrix', poster: null },
						createdAt: '2026-03-01T03:02:21Z',
						rating: 4,
						isRevisit: false,
						likeCount: 3,
						commentCount: 2,
						text: 'A spoiler.',
						containsSpoilers: true
					}
				]
			}
		} as never
	});
	const article = page.getByRole('article');
	await expect.element(article).toBeVisible();
	expect(article.getByRole('link', { name: /person.test/ }).all()).toHaveLength(0);
	expect(article.element().querySelector('time')).not.toBeNull();
	expect(article.element().querySelector('[aria-label*="stars"]')).not.toBeNull();
	await expect.element(article.getByRole('button', { name: 'Show review' })).toBeVisible();
	await expect.element(article.getByRole('button', { name: /Like this review/ })).toBeVisible();
	await expect
		.element(page.getByRole('button', { name: 'Show more reviews' }))
		.toHaveTextContent('Show more');
});
