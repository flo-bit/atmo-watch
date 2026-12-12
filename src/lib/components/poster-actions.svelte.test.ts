import { page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { posterSheet, posterStates, DIARY_HINT } from '../poster-state.svelte';
import PosterCards from '$lib/testing/PosterCards.svelte';
import PosterActions from './PosterActions.svelte';
import { createRawSnippet } from 'svelte';
import '../../routes/layout.css';

const lists = vi.hoisted(() => ({
	setWatchedStatus: vi.fn(),
	setLikedStatus: vi.fn(),
	setWatchlistStatus: vi.fn(),
	loadMediaListState: vi.fn()
}));
const remote = vi.hoisted(() => ({ loadPosterStatesFor: vi.fn() }));
vi.mock('$lib/list-write.remote', () => lists);
vi.mock('$lib/poster-state.remote', () => remote);

const item = { title: 'Alien', creativeWorkType: 'movie' as const, tmdbId: 348, poster: null };
const off = { watched: false, liked: false, watchlisted: false, diaryEntries: 0 };

beforeEach(async () => {
	for (const fn of [...Object.values(lists), ...Object.values(remote)]) fn.mockReset();
	document.body.className = 'atmo zinc fuchsia dark';
	posterStates.setViewer(null);
	await page.viewport(1280, 800);
});
afterEach(() => posterSheet.hide());

it('shows no actions when signed out', async () => {
	render(PosterCards, { item, showTitle: false });
	await expect.element(page.getByRole('link', { name: 'Alien' })).toBeInTheDocument();
	expect(page.getByRole('button', { name: 'Like' }).elements()).toHaveLength(0);
	expect(remote.loadPosterStatesFor).not.toHaveBeenCalled();
});

it('loads state for visible posters in one request and toggles optimistically', async () => {
	remote.loadPosterStatesFor.mockResolvedValue({
		'movie:348': off,
		'movie:1': { ...off, liked: true }
	});
	lists.setLikedStatus.mockResolvedValue({ liked: true });
	posterStates.setViewer('did:plc:me');
	render(PosterCards, { items: [item, { ...item, tmdbId: 1, title: 'Heat' }] });

	const like = page.getByRole('button', { name: 'Like' }).first();
	await expect.element(like).toBeEnabled();
	// Posters that come into view together share one request.
	expect(remote.loadPosterStatesFor).toHaveBeenCalledTimes(1);
	expect(remote.loadPosterStatesFor.mock.calls[0][0]).toEqual([
		{ creativeWorkType: 'movie', tmdbId: 348 },
		{ creativeWorkType: 'movie', tmdbId: 1 }
	]);
	await expect
		.element(page.getByRole('button', { name: 'Like' }).nth(1))
		.toHaveAttribute('aria-pressed', 'true');

	await page.getByRole('link', { name: 'Alien' }).hover();
	await like.click();
	await expect.element(like).toHaveAttribute('aria-pressed', 'true');
	await expect.poll(() => lists.setLikedStatus.mock.calls.length).toBe(1);
	expect(lists.setLikedStatus).toHaveBeenCalledWith({
		expectedDid: 'did:plc:me',
		media: { creativeWorkType: 'movie', tmdbId: 348, title: 'Alien' },
		liked: true
	});
});

it('reverts a failed toggle and refuses to unmark a film with diary entries', async () => {
	remote.loadPosterStatesFor.mockResolvedValue({
		'movie:348': { ...off, watched: true, diaryEntries: 2 }
	});
	lists.setWatchlistStatus.mockRejectedValue(new Error('Could not save'));
	lists.loadMediaListState.mockResolvedValue({ ...off, watched: true, diaryEntries: 2 });
	posterStates.setViewer('did:plc:me');
	render(PosterCards, { item, showTitle: false });

	const watchlist = page.getByRole('button', { name: 'Watchlist' });
	await expect.element(watchlist).toBeEnabled();
	await watchlist.click();
	await expect.element(page.getByRole('status')).toHaveTextContent('Could not save');
	await expect.element(watchlist).toHaveAttribute('aria-pressed', 'false');
	await expect
		.poll(() => lists.loadMediaListState.mock.calls[0]?.[0])
		.toEqual({
			creativeWorkType: 'movie',
			tmdbId: 348,
			authoritative: true
		});

	await page.getByRole('button', { name: 'Mark as unwatched' }).click();
	await expect.element(page.getByRole('status')).toHaveTextContent(DIARY_HINT);
	expect(lists.setWatchedStatus).not.toHaveBeenCalled();
});

it('shows the bar when a poster gets keyboard focus', async () => {
	remote.loadPosterStatesFor.mockResolvedValue({ 'movie:348': off });
	posterStates.setViewer('did:plc:me');
	render(PosterCards, { item, showTitle: false });
	await expect.element(page.getByRole('button', { name: 'Like' })).toBeEnabled();

	const bar = page.getByRole('group', { name: 'Quick actions for Alien' });
	await userEvent.unhover(page.getByRole('link', { name: 'Alien' }));
	await expect.element(bar).toHaveStyle({ opacity: '0' });
	await userEvent.tab();
	await userEvent.tab();
	await expect.element(bar).toHaveStyle({ opacity: '1' });
});

it('opens the sheet on a long press, not on a tap', async () => {
	remote.loadPosterStatesFor.mockResolvedValue({ 'movie:348': off });
	posterStates.setViewer('did:plc:me');
	render(PosterCards, { item, showTitle: false });
	const card = page.getByRole('link', { name: 'Alien' }).element().parentElement!;
	const press = (type: string, x = 10, y = 10) =>
		card.dispatchEvent(
			new PointerEvent(type, {
				bubbles: true,
				pointerType: 'touch',
				isPrimary: true,
				clientX: x,
				clientY: y
			})
		);

	press('pointerdown');
	press('pointerup');
	await new Promise((resolve) => setTimeout(resolve, 600));
	expect(posterSheet.open).toBe(false);

	// Moving (scrolling) cancels.
	press('pointerdown');
	press('pointermove', 10, 40);
	await new Promise((resolve) => setTimeout(resolve, 600));
	expect(posterSheet.open).toBe(false);

	press('pointerdown');
	await expect.poll(() => posterSheet.open).toBe(true);
	expect(posterSheet.item?.tmdbId).toBe(348);
	press('pointerup');
	// The click that ends the press doesn't navigate.
	const click = new MouseEvent('click', { bubbles: true, cancelable: true });
	page.getByRole('link', { name: 'Alien' }).element().dispatchEvent(click);
	expect(click.defaultPrevented).toBe(true);
});

it('gives small posters only the "More" button, which opens the sheet', async () => {
	posterStates.setViewer('did:plc:me');
	render(PosterActions, {
		item,
		variant: 'more',
		children: createRawSnippet(() => ({ render: () => '<a href="/movie/348">Alien</a>' }))
	});
	const more = page.getByRole('button', { name: 'Quick actions for Alien' });
	await expect.element(more).toBeInTheDocument();
	expect(page.getByRole('button', { name: 'Like' }).elements()).toHaveLength(0);
	await more.click();
	expect(posterSheet.open).toBe(true);
	// It needs no state of its own; the sheet loads it.
	expect(remote.loadPosterStatesFor).not.toHaveBeenCalled();
});
