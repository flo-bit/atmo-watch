import { page } from 'vitest/browser';
import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import MediaRatings from './MediaRatings.svelte';
import '../../routes/layout.css';

it('keeps focus and row height, ignoring late scores after a title change', async () => {
	await page.viewport(390, 844);
	const rating = (value: string) => ({
		imdbVotes: '200,000',
		ratings: [
			{ source: 'Internet Movie Database', value },
			{ source: 'Rotten Tomatoes', value: '80%' }
		]
	});
	const first = Promise.withResolvers<ReturnType<typeof rating>>();
	const second = Promise.withResolvers<ReturnType<typeof rating>>();
	const props = {
		summary: { count: 0, score: null, histogram: null },
		tmdbUrl: 'https://www.themoviedb.org/movie/550',
		tmdbScore: 8,
		tmdbRatingCount: 1234,
		imdbId: 'tt0000001',
		externalRatings: first.promise
	};
	const view = render(MediaRatings, props);
	await view.rerender({ ...props, imdbId: 'tt0000002', externalRatings: second.promise });
	const link = page.getByRole('link', { name: /View on TMDB/ }).element() as HTMLElement;
	link.focus();
	const height = link.parentElement!.offsetHeight;
	second.resolve(rating('8.8/10'));
	await expect.element(page.getByRole('link', { name: /View on IMDb/ })).toHaveTextContent('8.8');
	first.resolve(rating('4.0/10'));
	await first.promise;
	await expect.element(page.getByRole('link', { name: /View on IMDb/ })).toHaveTextContent('8.8');
	expect(document.activeElement).toBe(link);
	expect(link.parentElement!.offsetHeight).toBe(height);
});
