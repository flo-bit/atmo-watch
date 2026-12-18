import { page } from 'vitest/browser';
import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

vi.mock('$lib/bluesky.remote', () => ({
	loadPosts: async () => ({ reviews: [], cursor: null, critics: false })
}));
vi.mock('$lib/review-interactions.remote', () => ({ likeReview: vi.fn(), unlikeReview: vi.fn() }));

import type { FriendReviewsPage } from '$lib/home-signed-in.server';
import type { ReviewCardModel } from '@atmo-dev/kit/watch-data';
import FriendReviews from './+page.svelte';
import '../../layout.css';

const VIEWER = 'did:plc:viewer';

function review(n: number): ReviewCardModel {
	return {
		uri: `at://did:plc:a/social.popfeed.feed.review/r${n}`,
		createdAt: '2026-12-01T00:00:00.000Z',
		author: { did: 'did:plc:a', handle: 'a.test' },
		media: { tmdbId: n, creativeWorkType: 'movie', title: `Film ${n}`, poster: null },
		rating: 8,
		isRevisit: false,
		text: `Review ${n}`,
		containsSpoilers: false,
		likeCount: 0,
		commentCount: 0
	};
}

function show(
	reviews: Promise<FriendReviewsPage> | null,
	did: string | null = VIEWER,
	bluesky = false
) {
	render(FriendReviews, {
		data: { did, avatarUrl: undefined, reviews, bluesky } as never
	});
}

afterEach(() => vi.restoreAllMocks());

it('loads more reviews from the cursor until there are none', async () => {
	const fetchMock = vi
		.spyOn(globalThis, 'fetch')
		.mockResolvedValue(Response.json({ reviews: [review(2), review(3)], cursor: null }));
	show(Promise.resolve({ reviews: [review(1)], cursor: 'c1', followsCount: 2, error: false }));

	await expect.element(page.getByRole('heading', { name: 'Reviews from friends' })).toBeVisible();
	await expect.element(page.getByText('Review 1')).toBeVisible();
	await page.getByRole('button', { name: 'More reviews' }).click();
	await expect.element(page.getByText('Review 3')).toBeVisible();
	expect(fetchMock).toHaveBeenCalledWith('/api/friends/reviews?cursor=c1');
	await expect.element(page.getByRole('button', { name: 'More reviews' })).not.toBeInTheDocument();
});

it('says so when loading more fails', async () => {
	vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 502 }));
	show(Promise.resolve({ reviews: [review(1)], cursor: 'c1', followsCount: 2, error: false }));
	await page.getByRole('button', { name: 'More reviews' }).click();
	await expect.element(page.getByText('Could not load more reviews.')).toBeVisible();
});

it.each([false, true])('has empty, error and signed-out states (Bluesky %s)', async (bluesky) => {
	show(
		Promise.resolve({ reviews: [], cursor: null, followsCount: 3, error: false }),
		VIEWER,
		bluesky
	);
	await expect
		.element(page.getByText('None of the people you follow have written a review here yet.'))
		.toBeVisible();
	document.body.innerHTML = '';

	show(
		Promise.resolve({ reviews: [], cursor: null, followsCount: 0, error: true }),
		VIEWER,
		bluesky
	);
	await expect
		.element(page.getByText('Could not load reviews from the people you follow.'))
		.toBeVisible();
	document.body.innerHTML = '';

	show(null, null, bluesky);
	await expect.element(page.getByRole('button', { name: 'Log in' })).toBeVisible();
});
