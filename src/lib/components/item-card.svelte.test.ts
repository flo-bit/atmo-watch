import { page } from 'vitest/browser';
import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import ItemCard from './ItemCard.svelte';
import '../../routes/layout.css';

it('shows the title and year in a poster-shaped placeholder without a poster', async () => {
	render(ItemCard, {
		item: {
			creativeWorkType: 'movie',
			tmdbId: 1,
			title: 'Paris, Texas',
			poster: null,
			year: '1984'
		},
		showTitle: false
	});
	const tile = page.getByText('Paris, Texas');
	await expect.element(tile).toBeVisible();
	await expect.element(page.getByText('1984')).toBeVisible();
	expect(page.getByRole('img').elements()).toHaveLength(0);

	const box = tile.element().closest('.aspect-2\\/3')!.getBoundingClientRect();
	expect(box.height / box.width).toBeCloseTo(1.5, 1);
});
