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

it('dismisses the results on selection before the keyboard resizes the viewport', async () => {
	const pending = Promise.withResolvers<void>();
	navigation.goto.mockReturnValueOnce(pending.promise);
	const onNavigate = vi.fn();
	render(SearchCommand, { did: null, onNavigate });
	// Stay below the data-preload threshold so a slow click cannot consume the shared hint budget.
	await input().fill('Fig');
	const result = page.getByRole('option');
	await result.click();
	try {
		expect(navigation.goto).toHaveBeenCalledWith('/movie/550-fight-club');
		expect(onNavigate).toHaveBeenCalledOnce();
		window.visualViewport?.dispatchEvent(new Event('resize'));
		await expect.element(result).not.toBeInTheDocument();
	} finally {
		pending.resolve();
	}
});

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

it('warms only the first of several partial matches and still navigates on failed preload', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () =>
			Response.json([
				{ ...movie, tmdbId: 671, title: 'Harry Potter' },
				{ ...movie, tmdbId: 672, title: 'Harry Potter and the Chamber of Secrets' }
			])
		)
	);
	render(SearchCommand, { did: null });
	await input().fill('Har');
	const url = '/movie/671-harry-potter';
	await expect.poll(() => navigation.preloadCode.mock.calls).toEqual([[url]]);
	await new Promise((resolve) => setTimeout(resolve, 450));
	expect(navigation.preloadData).not.toHaveBeenCalled();
	await input().fill('Harry');
	await expect.poll(() => navigation.preloadData.mock.calls).toEqual([[url]]);
	await userEvent.keyboard('{Enter}');
	expect(navigation.goto).toHaveBeenCalledWith(url);
	expect(navigation.preloadCode).toHaveBeenCalledOnce();
});

it('shows year and kind under each title without a per-row review button', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () =>
			Response.json([
				{ ...movie, title: 'Dune', tmdbId: 438631, year: '2021' },
				{ ...movie, creativeWorkType: 'tv_show', title: 'Dune: Prophecy', tmdbId: 90228 }
			])
		)
	);
	render(SearchCommand, { dialog: true });
	await input().fill('Dune');
	await expect.element(page.getByRole('option', { name: /Dune 2021 · Movie/ })).toBeVisible();
	await expect
		.element(page.getByRole('option', { name: /Dune: Prophecy TV series/ }))
		.toBeVisible();
	expect(page.getByRole('button', { name: /review/i }).elements()).toHaveLength(0);
});

it('keeps dialog results in the same surface as the field and open after focus leaves', async () => {
	render(SearchCommand, { dialog: true });
	await input().fill('Fight');
	const list = page.getByRole('listbox');
	await expect.element(list).toBeVisible();
	expect(getComputedStyle(list.element()).position).not.toBe('absolute');
	(document.activeElement as HTMLElement | null)?.blur();
	await expect.element(page.getByRole('option')).toBeVisible();
});
