import type { ReviewCardModel } from '@atmo-dev/kit/watch-data';
import { page } from 'vitest/browser';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

vi.mock('$lib/review-interactions.remote', () => ({ likeReview: vi.fn(), unlikeReview: vi.fn() }));

import { loginDialog } from '$lib/login.svelte';
import HomeSignedOut from './HomeSignedOut.svelte';
import '../../../routes/layout.css';

function review(n: number): ReviewCardModel {
	return {
		uri: `at://did:plc:a/social.popfeed.feed.review/r${n}`,
		createdAt: '2026-12-01T00:00:00.000Z',
		author: { did: 'did:plc:a', handle: 'alice.test' },
		media: { tmdbId: n, creativeWorkType: 'movie', title: `Film ${n}`, poster: null },
		rating: 8,
		isRevisit: false,
		text: `Review ${n}`,
		containsSpoilers: false,
		likeCount: 0,
		commentCount: 0
	};
}

const trending = {
	tmdbId: 8,
	creativeWorkType: 'movie' as const,
	title: 'Trending',
	poster: null
};

beforeEach(() => {
	loginDialog.hide();
	vi.unstubAllGlobals();
});

it('shows the pitch, sign-in and import actions, and popular titles', async () => {
	render(HomeSignedOut, {
		data: {
			popularThisWeek: [trending],
			recentReviews: { reviews: [review(1)], cursor: null }
		}
	});

	await expect.element(page.getByRole('heading', { level: 1 })).toBeVisible();
	await expect.element(page.getByText(/Atmosphere account/)).toBeVisible();
	await expect
		.element(page.getByRole('link', { name: 'Import from Letterboxd' }))
		.toHaveAttribute('href', '/import');
	expect(document.querySelector('main > section img')).toBeNull();
	await expect.element(page.getByRole('heading', { name: 'Popular this week' })).toBeVisible();
	await expect.element(page.getByText('Review 1')).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'More reviews' })).not.toBeInTheDocument();

	await page.getByRole('button', { name: 'Sign in' }).click();
	expect(loginDialog.open).toBe(true);
});

it('expands and collapses the popular grid without affecting review pagination', async () => {
	await page.viewport(1280, 900);
	render(HomeSignedOut, {
		data: {
			popularThisWeek: Array.from({ length: 6 }, (_, index) => review(index + 1).media),
			recentReviews: { reviews: [review(7)], cursor: 'next' }
		}
	});
	const more = page.getByRole('button', { name: 'Show more: Popular this week' });
	await expect.element(more).toHaveAttribute('aria-expanded', 'false');
	await more.click();
	const less = page.getByRole('button', { name: 'Show less: Popular this week' });
	await expect.element(less).toHaveAttribute('aria-expanded', 'true');
	await less.click();
	await expect.element(more).toHaveAttribute('aria-expanded', 'false');
	await expect.element(page.getByRole('button', { name: 'Show more reviews' })).toBeVisible();
});

it('shows empty states without trending titles or reviews', async () => {
	render(HomeSignedOut, {
		data: { popularThisWeek: [], recentReviews: { reviews: [], cursor: null } }
	});

	await expect.element(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
	await expect
		.element(page.getByRole('heading', { name: 'Popular this week' }))
		.not.toBeInTheDocument();
	await expect.element(page.getByText('No reviews right now.')).toBeVisible();
});

it('loads more reviews on request and reports failures', async () => {
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(Response.json({ reviews: [review(2)], cursor: 'c2' }))
		.mockResolvedValueOnce(new Response('', { status: 502 }));
	vi.stubGlobal('fetch', fetch);

	render(HomeSignedOut, {
		data: { recentReviews: { reviews: [review(1)], cursor: 'c1' } }
	});

	await page.getByRole('button', { name: 'More reviews' }).click();
	await expect.element(page.getByText('Review 2')).toBeVisible();
	expect(fetch).toHaveBeenCalledWith('/api/reviews?cursor=c1');

	await page.getByRole('button', { name: 'More reviews' }).click();
	await expect.element(page.getByText('Could not load more reviews.')).toBeVisible();
});
