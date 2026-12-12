import { page } from 'vitest/browser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { loginDialog } from '../login.svelte';
import { reviewDialog } from '../review.svelte';
import type { MediaListState } from '../list-write.remote';
import MediaActions from './MediaActions.svelte';
import '../../routes/layout.css';

const lists = vi.hoisted(() => ({
	setWatchedStatus: vi.fn(),
	setLikedStatus: vi.fn(),
	setWatchlistStatus: vi.fn(),
	toggleListMembership: vi.fn()
}));
const reviews = vi.hoisted(() => ({ rateMedia: vi.fn() }));
const auth = vi.hoisted(() => ({ currentViewer: vi.fn(), invalidateAll: vi.fn() }));
vi.mock('$app/state', () => ({ page: { data: { did: 'did:plc:me' } } }));
vi.mock('$app/navigation', () => ({ invalidateAll: auth.invalidateAll }));
vi.mock('$lib/atproto/oauth.remote', () => ({ currentViewer: auth.currentViewer }));
vi.mock('$lib/list-write.remote', () => lists);
vi.mock('$lib/review-write.remote', () => reviews);

const item = { title: 'Alien', creativeWorkType: 'movie' as const, tmdbId: 348, poster: null };
const media = { creativeWorkType: 'movie', tmdbId: 348, title: 'Alien' };
const empty: MediaListState = {
	lists: [],
	watched: false,
	watchlisted: false,
	liked: false,
	rating: 0,
	diaryEntries: 0
};

beforeEach(() => {
	for (const fn of [...Object.values(lists), ...Object.values(reviews), ...Object.values(auth)])
		fn.mockReset();
	document.body.className = 'atmo zinc fuchsia dark';
	return page.viewport(390, 700);
});
afterEach(() => {
	loginDialog.hide();
	reviewDialog.hide();
});

it('toggles like and watchlist optimistically', async () => {
	lists.setLikedStatus.mockResolvedValue({ liked: true });
	lists.setWatchlistStatus.mockResolvedValue({ selected: true });
	const onStateChange = vi.fn();
	render(MediaActions, { item, did: 'did:plc:me', state: empty, onStateChange });

	await page.getByRole('button', { name: 'Like', exact: true }).click();
	await expect.poll(() => lists.setLikedStatus.mock.calls.length).toBe(1);
	expect(lists.setLikedStatus).toHaveBeenCalledWith({
		expectedDid: 'did:plc:me',
		media,
		liked: true
	});
	expect(onStateChange.mock.calls[0][0]).toMatchObject({ liked: true });

	await page.getByRole('button', { name: 'Watchlist', exact: true }).click();
	await expect.poll(() => lists.setWatchlistStatus.mock.calls.length).toBe(1);
	expect(lists.setWatchlistStatus).toHaveBeenCalledWith({
		expectedDid: 'did:plc:me',
		media,
		selected: true,
		expected: []
	});
});

it('rolls back a failed toggle and shows the error', async () => {
	lists.setWatchedStatus.mockRejectedValue(new Error('Could not save'));
	const onStateChange = vi.fn();
	render(MediaActions, { item, did: 'did:plc:me', state: empty, onStateChange });

	await page.getByRole('button', { name: 'Mark as watched' }).click();
	await expect.poll(() => onStateChange.mock.calls.length).toBe(2);
	expect(onStateChange.mock.calls.map(([state]) => state.watched)).toEqual([true, false]);
	await expect.element(page.getByRole('alert')).toHaveTextContent('Could not save');
});

it('refreshes an expired viewer on a 401 without replaying the action', async () => {
	auth.currentViewer.mockResolvedValue(null);
	lists.setLikedStatus.mockRejectedValue({
		status: 401,
		body: { message: 'Log in to manage lists' }
	});
	const { rerender } = render(MediaActions, { item, did: 'did:plc:me', state: empty });
	const like = page.getByRole('button', { name: 'Like', exact: true });
	await like.click();
	await expect.poll(() => auth.invalidateAll).toHaveBeenCalledOnce();
	await rerender({ did: null, state: null });
	await expect.element(page.getByRole('alert')).not.toBeInTheDocument();
	await like.click();
	expect(loginDialog.open).toBe(true);
	expect(lists.setLikedStatus).toHaveBeenCalledOnce();
});

it('keeps the viewer when the account still matches or a permission is refused', async () => {
	auth.currentViewer.mockResolvedValue('did:plc:me');
	lists.setLikedStatus
		.mockRejectedValueOnce({ status: 401 })
		.mockRejectedValueOnce({ status: 403 });
	render(MediaActions, { item, did: 'did:plc:me', state: empty });
	const like = page.getByRole('button', { name: 'Like', exact: true });
	await like.click();
	await like.click();
	expect(auth.currentViewer).toHaveBeenCalledOnce();
	expect(auth.invalidateAll).not.toHaveBeenCalled();
});

it('refuses to unmark watched while there are diary entries', async () => {
	render(MediaActions, {
		item,
		did: 'did:plc:me',
		state: { ...empty, watched: true, rating: 8, diaryEntries: 2 }
	});

	await page.getByRole('button', { name: 'Mark as unwatched' }).click();
	await expect.element(page.getByRole('status')).toHaveTextContent('Delete them first');
	await expect
		.element(page.getByRole('link', { name: 'your diary' }))
		.toHaveAttribute('href', '/profile/did:plc:me/diary');
	expect(lists.setWatchedStatus).not.toHaveBeenCalled();
});

it('unmarks watched without diary entries', async () => {
	lists.setWatchedStatus.mockResolvedValue({ watched: false });
	render(MediaActions, { item, did: 'did:plc:me', state: { ...empty, watched: true } });

	await page.getByRole('button', { name: 'Mark as unwatched' }).click();
	await expect.poll(() => lists.setWatchedStatus.mock.calls.length).toBe(1);
	expect(lists.setWatchedStatus).toHaveBeenCalledWith({
		expectedDid: 'did:plc:me',
		media,
		watched: false
	});
});

it('rates with half stars, clears, and opens the log with the rating', async () => {
	reviews.rateMedia.mockResolvedValue({});
	const onRefresh = vi.fn().mockResolvedValue(undefined);
	const onStateChange = vi.fn();
	const { rerender } = render(MediaActions, {
		item,
		did: 'did:plc:me',
		state: empty,
		onStateChange,
		onRefresh
	});

	await page.getByRole('radio', { name: '3.5 out of 5 stars' }).click();
	await expect.poll(() => reviews.rateMedia.mock.calls.length).toBe(1);
	expect(reviews.rateMedia.mock.calls[0][0]).toMatchObject({ media, rating: 7 });
	expect(reviews.rateMedia.mock.calls[0][0].today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	expect(onStateChange.mock.calls[0][0]).toMatchObject({ rating: 7, watched: true });
	await expect.poll(() => onRefresh.mock.calls.length).toBe(1);

	// Unrated shows only the stars; the rating line appears once there is one.
	await expect.element(page.getByText('rated')).not.toBeInTheDocument();
	const ratingTarget = { uri: 'at://did:plc:me/social.popfeed.feed.review/displayed', cid: 'cid' };
	await rerender({ state: { ...empty, watched: true, rating: 7, diaryEntries: 1, ratingTarget } });
	await expect.element(page.getByText('rated 3.5')).toBeVisible();
	await page.getByRole('button', { name: 'Clear rating' }).click();
	await expect.poll(() => reviews.rateMedia.mock.calls.length).toBe(2);
	expect(reviews.rateMedia.mock.calls[1][0]).toMatchObject({ rating: 0, expected: ratingTarget });

	await page.getByRole('button', { name: 'Log', exact: true }).click();
	expect(reviewDialog.open).toBe(true);
	expect(reviewDialog.rating).toBe(7);
});

it('refreshes after a partial clear without repeating it and shows the conflict', async () => {
	reviews.rateMedia.mockRejectedValue({ status: 409, body: { message: 'Check the diary.' } });
	const onRefresh = vi.fn().mockResolvedValue(undefined);
	render(MediaActions, {
		item,
		did: 'did:plc:me',
		state: { ...empty, watched: true, rating: 7, diaryEntries: 1 },
		onRefresh
	});
	await page.getByRole('button', { name: 'Clear rating' }).click();
	await expect.element(page.getByRole('alert')).toHaveTextContent('Check the diary.');
	expect(reviews.rateMedia).toHaveBeenCalledTimes(1);
	expect(onRefresh).toHaveBeenCalledWith(true);
});

it('keeps the stars focusable and ignores picks while a rating saves', async () => {
	let finish = () => {};
	reviews.rateMedia.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
	render(MediaActions, { item, did: 'did:plc:me', state: empty, onRefresh: vi.fn() });

	const stars = page.getByRole('group', { name: 'Your rating' });
	const pick = page.getByRole('radio', { name: '3.5 out of 5 stars' });
	await pick.click();
	await expect.element(stars).toHaveAttribute('aria-busy', 'true');
	await expect.element(pick).toBeEnabled();
	await page.getByRole('radio', { name: '5 out of 5 stars', exact: true }).click();
	expect(reviews.rateMedia).toHaveBeenCalledTimes(1);

	finish();
	await expect.element(stars).not.toHaveAttribute('aria-busy');
});

it('opens login for every action when signed out', async () => {
	render(MediaActions, { item, did: null });
	for (const name of ['Mark as watched', 'Like', 'Watchlist', 'Log']) {
		loginDialog.hide();
		await page.getByRole('button', { name, exact: true }).click();
		expect(loginDialog.open).toBe(true);
	}
	loginDialog.hide();
	await page.getByRole('radio', { name: '4 out of 5 stars' }).click();
	expect(loginDialog.open).toBe(true);
	expect(reviewDialog.open).toBe(false);
	for (const fn of [...Object.values(lists), ...Object.values(reviews)]) {
		expect(fn).not.toHaveBeenCalled();
	}
});

it('dims the controls until the first state load, without changing their size', async () => {
	const { rerender } = render(MediaActions, { item, did: 'did:plc:me', loading: true });
	const panel = page.getByTestId('media-actions');
	await expect.element(panel).toHaveAttribute('aria-busy', 'true');
	const loadingHeight = panel.element().getBoundingClientRect().height;

	await rerender({ loading: false, state: empty });
	await expect.element(panel).toHaveAttribute('aria-busy', 'false');
	expect(panel.element().getBoundingClientRect().height).toBe(loadingHeight);
});

it('offers a retry when the state could not be loaded', async () => {
	const onRefresh = vi.fn().mockResolvedValue(undefined);
	render(MediaActions, {
		item,
		did: 'did:plc:me',
		stateError: 'Could not load your lists.',
		onRefresh
	});
	await expect.element(page.getByRole('alert')).toHaveTextContent('Could not load your lists.');
	await page.getByRole('button', { name: 'retry' }).click();
	expect(onRefresh).toHaveBeenCalledTimes(1);
});

it('fits a 390px screen', async () => {
	render(MediaActions, {
		item,
		did: 'did:plc:me',
		trailerUrl: 'https://www.youtube.com/watch?v=abc',
		state: empty
	});
	await expect.element(page.getByRole('button', { name: 'Log', exact: true })).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'add to list' })).toBeVisible();
	await expect
		.element(page.getByRole('button', { name: 'Play the trailer for Alien' }))
		.toBeVisible();
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
});
