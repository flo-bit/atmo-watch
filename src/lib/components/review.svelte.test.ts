import { page, userEvent } from 'vitest/browser';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

vi.mock('$lib/review-interactions.remote', () => ({ likeReview: vi.fn(), unlikeReview: vi.fn() }));

import type { ReviewCardModel } from '$lib/types';
import Review from './Review.svelte';
import '../../routes/layout.css';

const text = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of a long review.`).join('\n');

const review: ReviewCardModel = {
	uri: 'at://did:plc:a/social.popfeed.feed.review/r1',
	createdAt: '2026-12-01T00:00:00.000Z',
	author: { did: 'did:plc:a', handle: 'a.test' },
	media: { tmdbId: 1, creativeWorkType: 'movie', title: 'Film', poster: null },
	rating: 8,
	isRevisit: false,
	text,
	containsSpoilers: true,
	likeCount: 0,
	commentCount: 0
};

it('hides a long spoiler behind a short block and reveals it from the keyboard', async () => {
	await page.viewport(1280, 800);
	render(Review, { review });

	const reveal = page.getByRole('button', { name: /This review may contain spoilers/ });
	await expect.element(reveal).toBeVisible();
	const block = reveal.element().parentElement!;
	expect(block.getBoundingClientRect().height).toBeLessThanOrEqual(88);

	(reveal.element() as HTMLElement).focus();
	await userEvent.keyboard('{Enter}');
	await expect.element(reveal).not.toBeInTheDocument();
	const paragraph = page.getByText('Line 40 of a long review.', { exact: false });
	await expect.element(paragraph).toBeVisible();
	expect(paragraph.element().getAttribute('aria-hidden')).toBe('false');
});

it('drops the viewer’s like when they sign out', async () => {
	const liked = { ...review, text: 'Good.', containsSpoilers: false, likeCount: 1 };
	const { rerender } = render(Review, {
		review: { ...liked, viewerLikeUri: 'at://did:plc:me/social.popfeed.feed.like/l1' },
		viewerDid: 'did:plc:me'
	});
	const like = page.getByRole('button', { name: /like this review/i });
	await expect.element(like).toHaveAttribute('aria-pressed', 'true');

	// The same review card, reused by the page once its data loads signed out.
	await rerender({ viewerDid: null });
	await expect.element(like).toHaveAttribute('aria-pressed', 'false');
	await expect.element(like).toHaveAccessibleName('Like this review, 1 like');
});
