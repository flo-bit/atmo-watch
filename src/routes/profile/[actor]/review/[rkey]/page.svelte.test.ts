import { page } from 'vitest/browser';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import Review from './+page.svelte';
import '../../../../layout.css';

vi.mock('$app/state', () => ({
	page: {
		params: { actor: 'alice.test', rkey: 'entry' },
		url: new URL('http://localhost/profile/alice.test/review/entry?comments=2')
	}
}));
const author = { did: 'did:plc:alice', handle: 'alice.test' };
const review = {
	uri: `at://${author.did}/social.popfeed.feed.review/entry`,
	author,
	media: { creativeWorkType: 'movie', tmdbId: 1, title: 'Film', poster: null },
	createdAt: '2026-03-01T03:02:21Z',
	rating: 4,
	text: 'Review text'
};

it('keeps the total, likes and navigation when replies fail', async () => {
	await page.viewport(390, 844);
	render(Review, {
		data: {
			did: null,
			review,
			likeCount: 7,
			commentCount: 103,
			commentPage: 2,
			commentPages: 4,
			replyPage: 2,
			commentsIncomplete: true,
			comments: [
				{
					uri: 'test',
					author,
					createdAt: review.createdAt,
					parentUri: review.uri,
					text: 'Still here'
				}
			]
		} as never
	});
	await expect.element(page.getByText('Still here')).toBeVisible();
	await expect.element(page.getByRole('heading', { name: 'Comments 103' })).toBeVisible();
	await expect
		.element(page.getByRole('link', { name: 'Retry' }))
		.toHaveAttribute(
			'href',
			'/profile/alice.test/review/entry?comments=2&replies=2#comments-heading'
		);
	await expect
		.element(page.getByRole('link', { name: 'Earlier replies' }))
		.toHaveAttribute('href', '/profile/alice.test/review/entry?comments=2#comments-heading');
	await expect.element(page.getByRole('button', { name: /7 likes/ })).toBeVisible();
	const nav = page.getByRole('navigation', { name: 'Comment pages' });
	for (const [name, number] of [
		['previous', 1],
		['next', 3]
	] as const) {
		await expect
			.element(nav.getByRole('link', { name }))
			.toHaveAttribute(
				'href',
				`/profile/alice.test/review/entry?comments=${number}#comments-heading`
			);
	}
});
