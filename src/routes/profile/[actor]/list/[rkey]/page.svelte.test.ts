import { page } from 'vitest/browser';
import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import List from './+page.svelte';
import '../../../../layout.css';

it('renders duplicate titles and links around a deep page', async () => {
	await page.viewport(390, 844);
	const author = { did: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', handle: 'alice.test' };
	const film = { creativeWorkType: 'movie', tmdbId: 1, title: 'Film', poster: null };
	render(List, {
		data: {
			list: {
				author,
				uri: `at://${author.did}/social.popfeed.feed.list/big`,
				cid: 'bafyreifgvhihgctpr5sx3fyxhzcnp53q6qkfz2wh6mtqeqw5vrs43oqtba',
				rkey: 'big',
				name: 'Big list',
				itemCount: 10000,
				createdAt: '2026-03-01T00:00:00Z'
			},
			items: [film, film],
			currentPage: 150,
			totalPages: 167
		} as never
	});
	await expect.element(page.getByText('10000 items')).toBeVisible();
	await expect
		.element(page.getByRole('button', { name: 'More options for this list' }))
		.toBeVisible();
	const nav = page.getByRole('navigation', { name: 'List pages' });
	await expect.element(nav).toHaveTextContent('150 / 167');
	for (const [name, number] of [
		['previous', 149],
		['next', 151]
	] as const) {
		await expect
			.element(nav.getByRole('link', { name }))
			.toHaveAttribute('href', `/profile/${author.did}/list/big?page=${number}`);
	}
	expect(document.querySelectorAll('a[href^="/movie/1-"]')).toHaveLength(2);
});
