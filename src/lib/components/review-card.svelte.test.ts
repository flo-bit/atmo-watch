import type { ReviewCardModel } from '@atmo-dev/kit/watch-data';
import { page, userEvent } from 'vitest/browser';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

const remote = vi.hoisted(() => ({ likeReview: vi.fn(), unlikeReview: vi.fn() }));
vi.mock('$lib/review-interactions.remote', () => remote);

import { ReviewCard } from '@atmo-dev/kit/watch';
import { loginDialog } from '$lib/login.svelte';
import { likes, links } from '$lib/watch-cards';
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
const plain = { ...review, text: 'Good.', containsSpoilers: false };
// The props every page passes.
const app = { links, likes, onsignin: loginDialog.show };

beforeEach(() => {
	remote.likeReview.mockReset();
	remote.unlikeReview.mockReset();
	loginDialog.hide();
});

it('hides a long spoiler behind a short block and reveals it from the keyboard', async () => {
	await page.viewport(1280, 800);
	render(ReviewCard, { review, ...app });

	const reveal = page.getByRole('button', { name: 'Show review' });
	await expect.element(reveal).toHaveAccessibleDescription('This review may contain spoilers');
	const block = reveal.element().parentElement!;
	expect(block.getBoundingClientRect().height).toBeLessThanOrEqual(88);

	(reveal.element() as HTMLElement).focus();
	await userEvent.keyboard('{Enter}');
	await expect.element(reveal).not.toBeInTheDocument();
	const paragraph = page.getByText('Line 40 of a long review.', { exact: false });
	await expect.element(paragraph).toBeVisible();
	expect(paragraph.element().getAttribute('aria-hidden')).toBe('false');
});

it('links to atmo.watch’s own pages in the same tab', async () => {
	render(ReviewCard, { review: { ...plain, commentCount: 2 }, ...app });
	await expect
		.element(page.getByRole('link', { name: 'Film' }).first())
		.toHaveAttribute('href', '/movie/1-film');
	await expect
		.element(page.getByRole('link', { name: '@a.test' }))
		.toHaveAttribute('href', '/profile/did:plc:a');
	const comments = page.getByRole('link', { name: '2 comments on this review' });
	await expect.element(comments).toHaveAttribute('href', '/profile/did:plc:a/review/r1');
	for (const link of page.getByRole('link').elements()) {
		expect(link.getAttribute('target')).toBeNull();
	}
});

it('likes and unlikes through the review remote functions', async () => {
	remote.likeReview.mockResolvedValue({ uri: 'at://did:plc:me/social.popfeed.feed.like/l1' });
	remote.unlikeReview.mockResolvedValue(undefined);
	render(ReviewCard, { review: plain, viewerDid: 'did:plc:me', ...app });

	const like = page.getByRole('button', { name: /like this review/i });
	await like.click();
	await expect.element(like).toHaveAttribute('aria-pressed', 'true');
	await expect.element(like).toHaveAccessibleName('Unlike this review, 1 like');
	expect(remote.likeReview).toHaveBeenCalledWith({ reviewUri: review.uri });

	await like.click();
	await expect.element(like).toHaveAttribute('aria-pressed', 'false');
	expect(remote.unlikeReview).toHaveBeenCalledWith({
		reviewUri: review.uri,
		likeUri: 'at://did:plc:me/social.popfeed.feed.like/l1'
	});
});

it('asks a signed-out viewer to sign in to like', async () => {
	render(ReviewCard, { review: plain, ...app });
	await page.getByRole('button', { name: 'Like this review' }).click();
	expect(loginDialog.open).toBe(true);
	expect(remote.likeReview).not.toHaveBeenCalled();
});

it('drops the viewer’s like when they sign out', async () => {
	const liked = { ...plain, likeCount: 1 };
	const { rerender } = render(ReviewCard, {
		review: { ...liked, viewerLikeUri: 'at://did:plc:me/social.popfeed.feed.like/l1' },
		viewerDid: 'did:plc:me',
		...app
	});
	const like = page.getByRole('button', { name: /like this review/i });
	await expect.element(like).toHaveAttribute('aria-pressed', 'true');

	// The same review card, reused by the page once its data loads signed out.
	await rerender({ viewerDid: null });
	await expect.element(like).toHaveAttribute('aria-pressed', 'false');
	await expect.element(like).toHaveAccessibleName('Like this review, 1 like');
});
