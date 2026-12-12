import { page } from 'vitest/browser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { reviewDialog } from '../review.svelte';
import ReviewDialog from './ReviewDialog.svelte';
import '../../routes/layout.css';

const remote = vi.hoisted(() => ({
	loadLogDraft: vi.fn(),
	saveLog: vi.fn(),
	deleteLog: vi.fn()
}));
vi.mock('$lib/review-write.remote', () => remote);
const setLikedStatus = vi.hoisted(() => vi.fn());
vi.mock('$lib/list-write.remote', () => ({ setLikedStatus }));
vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn() }));

const did = 'did:plc:me';
const item = { title: 'Alien', creativeWorkType: 'movie' as const, tmdbId: 348, poster: null };

beforeEach(() => {
	remote.loadLogDraft.mockReset();
	remote.saveLog.mockReset();
	remote.deleteLog.mockReset();
	setLikedStatus.mockReset();
	document.body.className = 'atmo zinc fuchsia dark';
	return page.viewport(420, 640);
});
// Unmounting cancels the close timer that saving or deleting starts.
afterEach(() => reviewDialog.hide());

it('logs a new rewatch on a past date', async () => {
	remote.loadLogDraft.mockResolvedValue({ previouslyLogged: true, entry: null });
	remote.saveLog.mockResolvedValue({ uri: 'at://x', kind: 'review' });
	render(ReviewDialog, { did });
	reviewDialog.show(item);

	const rewatch = page.getByRole('checkbox', { name: 'rewatch' });
	await expect.element(rewatch).toBeChecked();
	const date = page.getByLabelText('watched on');
	await date.fill('2026-03-14');
	await page.getByRole('radio', { name: '3.5 out of 5 stars' }).click();
	await page.getByRole('button', { name: 'log', exact: true }).click();

	await expect.poll(() => remote.saveLog.mock.calls.length).toBe(1);
	expect(remote.saveLog.mock.calls[0][0]).toMatchObject({
		expectedDid: did,
		watchedDate: '2026-03-14',
		rating: 7,
		isRevisit: true,
		text: ''
	});
	expect(remote.saveLog.mock.calls[0][0].entryUri).toBeUndefined();
});

it('logs without a rating and starts with rewatch off for a first watch', async () => {
	remote.loadLogDraft.mockResolvedValue({ previouslyLogged: false, entry: null });
	remote.saveLog.mockResolvedValue({ uri: 'at://x', kind: 'watched' });
	render(ReviewDialog, { did });
	reviewDialog.show(item);

	await expect.element(page.getByRole('checkbox', { name: 'rewatch' })).not.toBeChecked();
	await page.getByRole('button', { name: 'log', exact: true }).click();
	await expect.poll(() => remote.saveLog.mock.calls.length).toBe(1);
	expect(remote.saveLog.mock.calls[0][0]).toMatchObject({ rating: 0, isRevisit: false });
});

it('edits and deletes an existing entry', async () => {
	const entryUri = 'at://did:plc:me/social.popfeed.feed.review/3abc';
	remote.loadLogDraft.mockResolvedValue({
		previouslyLogged: true,
		entry: {
			kind: 'review',
			watchedDate: '2025-10-31',
			rating: 8,
			cid: 'displayed',
			text: 'Still scary.',
			containsSpoilers: false,
			isRevisit: false
		}
	});
	remote.deleteLog.mockResolvedValue({ deleted: true });
	render(ReviewDialog, { did });
	reviewDialog.show(item, { entryUri });

	await expect.element(page.getByLabelText('watched on')).toHaveValue('2025-10-31');
	await expect.element(page.getByRole('checkbox', { name: 'rewatch' })).not.toBeChecked();
	await expect.element(page.getByRole('textbox', { name: 'Review' })).toHaveValue('Still scary.');

	const remove = page.getByRole('button', { name: 'delete', exact: true });
	await remove.click();
	await page.getByRole('button', { name: 'really delete?' }).click();
	await expect.poll(() => remote.deleteLog.mock.calls.length).toBe(1);
	expect(remote.deleteLog).toHaveBeenCalledWith({
		expectedDid: did,
		entryUri,
		entryCid: 'displayed',
		media: { creativeWorkType: 'movie', tmdbId: 348 }
	});
});

it('saves an edit opened from the diary without sending its CDN poster', async () => {
	const entryUri = 'at://did:plc:me/social.popfeed.feed.review/3abc';
	remote.loadLogDraft.mockResolvedValue({
		previouslyLogged: true,
		entry: {
			kind: 'review',
			watchedDate: '2025-10-31',
			rating: 8,
			cid: 'displayed',
			text: '',
			containsSpoilers: false,
			isRevisit: true
		}
	});
	remote.saveLog.mockResolvedValue({ uri: entryUri, kind: 'review' });
	render(ReviewDialog, { did });
	reviewDialog.show(
		{
			...item,
			poster: { source: 'remote', url: 'https://cdn.bsky.app/img/feed_thumbnail/plain/x/y@webp' }
		},
		{ entryUri }
	);

	await expect.element(page.getByLabelText('watched on')).toHaveValue('2025-10-31');
	await page.getByRole('radio', { name: '3.5 out of 5 stars' }).click();
	await page.getByRole('button', { name: 'save', exact: true }).click();
	await expect.poll(() => remote.saveLog.mock.calls.length).toBe(1);
	expect(remote.saveLog.mock.calls[0][0]).toMatchObject({
		entryUri,
		entryCid: 'displayed',
		rating: 7
	});
	expect(remote.saveLog.mock.calls[0][0].media.posterUrl).toBeUndefined();
});

it('keeps a long imported review editable and saves it', async () => {
	const entryUri = 'at://did:plc:me/social.popfeed.feed.review/3long';
	const text = 'a'.repeat(12_000);
	remote.loadLogDraft.mockResolvedValue({
		previouslyLogged: true,
		entry: {
			kind: 'review',
			watchedDate: '2024-05-01',
			rating: 6,
			text,
			containsSpoilers: false,
			isRevisit: false
		}
	});
	remote.saveLog.mockResolvedValue({ uri: entryUri, kind: 'review' });
	render(ReviewDialog, { did });
	reviewDialog.show(item, { entryUri });

	const textbox = page.getByRole('textbox', { name: 'Review' });
	await expect.element(textbox).toHaveValue(text);
	await expect.element(textbox).toHaveAttribute('maxlength', '100000');
	await page.getByRole('button', { name: 'save', exact: true }).click();
	await expect.poll(() => remote.saveLog.mock.calls.length).toBe(1);
	expect(remote.saveLog.mock.calls[0][0].text).toBe(text);
});

it('allows 10,000 characters for a new review', async () => {
	remote.loadLogDraft.mockResolvedValue({ previouslyLogged: false, entry: null });
	render(ReviewDialog, { did });
	reviewDialog.show(item);
	await expect
		.element(page.getByRole('textbox', { name: 'Review' }))
		.toHaveAttribute('maxlength', '10000');
});

it('starts a new log with the rating from the page and saves the heart', async () => {
	remote.loadLogDraft.mockResolvedValue({ previouslyLogged: false, liked: false, entry: null });
	remote.saveLog.mockResolvedValue({ uri: 'at://x', kind: 'review' });
	setLikedStatus.mockResolvedValue({ liked: true });
	render(ReviewDialog, { did });
	reviewDialog.show(item, { rating: 9 });

	await expect.element(page.getByRole('radio', { name: '4.5 out of 5 stars' })).toBeChecked();
	const heart = page.getByRole('button', { name: 'Like', exact: true });
	await expect.element(heart).toHaveAttribute('aria-pressed', 'false');
	await heart.click();
	await page.getByRole('button', { name: 'log', exact: true }).click();

	await expect.poll(() => setLikedStatus.mock.calls.length).toBe(1);
	expect(remote.saveLog.mock.calls[0][0]).toMatchObject({ rating: 9 });
	expect(setLikedStatus.mock.calls[0][0]).toMatchObject({
		expectedDid: did,
		media: { tmdbId: 348 },
		liked: true
	});
});

it('leaves the Liked list alone when the heart did not change', async () => {
	remote.loadLogDraft.mockResolvedValue({ previouslyLogged: true, liked: true, entry: null });
	remote.saveLog.mockResolvedValue({ uri: 'at://x', kind: 'watched' });
	render(ReviewDialog, { did });
	reviewDialog.show(item);

	await expect
		.element(page.getByRole('button', { name: 'Like', exact: true }))
		.toHaveAttribute('aria-pressed', 'true');
	await page.getByRole('button', { name: 'log', exact: true }).click();
	await expect.poll(() => remote.saveLog.mock.calls.length).toBe(1);
	expect(setLikedStatus).not.toHaveBeenCalled();
});
