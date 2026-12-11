import { page } from 'vitest/browser';
import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { RatingSummary } from '@atmo-dev/kit/watch';
import MediaFriends from './MediaFriends.svelte';
import '../../routes/layout.css';

it('shows stars for rated friends and a word for the others', async () => {
	render(MediaFriends, {
		friends: [
			{ author: { did: 'did:plc:a', handle: 'a.test', displayName: 'Ada' }, rating: 9 },
			{ author: { did: 'did:plc:b', handle: 'b.test' } },
			{
				author: { did: 'did:plc:c', handle: 'c.test' },
				reviewUri: 'at://did:plc:c/social.popfeed.feed.review/r1'
			}
		]
	});
	await expect.element(page.getByRole('link', { name: 'Ada: 4.5 out of 5 stars' })).toBeVisible();
	await expect
		.element(page.getByRole('link', { name: '@b.test: watched' }))
		.toHaveTextContent('watched');
	await expect
		.element(page.getByRole('link', { name: '@c.test: watched, with a review' }))
		.toHaveAttribute('href', '/profile/did:plc:c/review/r1');
});

it('renders nothing without friends', async () => {
	const { container } = render(MediaFriends, { friends: [] });
	expect(container.querySelector('section')).toBeNull();
});

it('shows the friends average only when a friend rated it', async () => {
	const { rerender } = render(RatingSummary, {
		score: 8,
		count: 3,
		histogram: [0, 0, 0, 0, 0, 0, 1, 1, 1, 0],
		friendsScore: null,
		friendsCount: 0
	});
	await expect.element(page.getByText('3 ratings')).toBeVisible();
	expect(page.getByText(/friend/).elements()).toHaveLength(0);
	await rerender({ friendsScore: 9, friendsCount: 1 });
	await expect.element(page.getByText('1 friend')).toBeVisible();
});
