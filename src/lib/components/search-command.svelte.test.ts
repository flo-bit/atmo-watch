import { page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import SearchCommand from './SearchCommand.svelte';
import '../../routes/layout.css';

const navigation = vi.hoisted(() => ({
	goto: vi.fn(),
	preloadCode: vi.fn(),
	preloadData: vi.fn()
}));
vi.mock('$app/navigation', () => navigation);
vi.mock('$app/state', () => ({ navigating: { to: null } }));
const movie = {
	creativeWorkType: 'movie' as const,
	tmdbId: 550,
	title: 'Fight Club',
	poster: null
};
const input = () => page.getByPlaceholder('Search movies and TV shows…');

beforeEach(async () => {
	await page.viewport(390, 844);
	vi.clearAllMocks();
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json([movie]))
	);
	navigation.preloadCode.mockResolvedValue(undefined);
	navigation.preloadData.mockRejectedValue(new Error('offline'));
});
afterEach(() => vi.unstubAllGlobals());

it('never preloads for a picker, even on an exact match', async () => {
	const onSelect = vi.fn();
	render(SearchCommand, { did: null, onSelect });
	await input().fill(movie.title);
	await expect.element(page.getByRole('option')).toBeVisible();
	await userEvent.keyboard('{Enter}');
	expect(onSelect).toHaveBeenCalledWith(movie);
	expect(navigation.preloadCode).not.toHaveBeenCalled();
	expect(navigation.preloadData).not.toHaveBeenCalled();
	expect(navigation.goto).not.toHaveBeenCalled();
});

it('warms shared code for a partial search; a rejected exact-match hint does not break Enter', async () => {
	render(SearchCommand, { did: null });
	await input().fill('Fight');
	const url = '/movie/550-fight-club';
	await expect.poll(() => navigation.preloadCode.mock.calls).toEqual([[url]]);
	await new Promise((resolve) => setTimeout(resolve, 450));
	expect(navigation.preloadData).not.toHaveBeenCalled();
	await input().fill('fight club');
	await expect.poll(() => navigation.preloadData.mock.calls).toEqual([[url]]);
	await userEvent.keyboard('{Enter}');
	expect(navigation.goto).toHaveBeenCalledWith(url);
	expect(navigation.preloadCode).toHaveBeenCalledOnce();
});
