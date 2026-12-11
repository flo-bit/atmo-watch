import { page } from 'vitest/browser';
import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { PosterCard } from '@atmo-dev/kit/watch';
import PosterCards from '$lib/testing/PosterCards.svelte';
import '../../routes/layout.css';

it('shows the title and year in a poster-shaped placeholder without a poster', async () => {
	render(PosterCards, {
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

it('keeps 2:3 when the card is narrow, as in the favourites row on a phone', async () => {
	const { container } = render(PosterCard, {
		item: {
			creativeWorkType: 'movie',
			tmdbId: 2,
			title: 'Her',
			poster: { source: 'tmdb', path: '/her.jpg' },
			year: '2013'
		},
		showTitle: false
	});
	(container as HTMLElement).style.width = '80px';
	const box = page
		.getByRole('img', { name: 'Poster for Her' })
		.element()
		.parentElement!.getBoundingClientRect();
	expect(box.width).toBeCloseTo(80, 0);
	expect(box.height).toBeCloseTo(120, 0);
});
