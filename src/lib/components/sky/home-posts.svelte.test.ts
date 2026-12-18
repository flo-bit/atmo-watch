import { beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import HomePosts from './HomePosts.svelte';
import { fixture } from './fixture';
import type { SkyPage } from '$lib/bluesky';
const loadPosts = vi.hoisted(() => vi.fn());
vi.mock('$lib/bluesky.remote', () => ({ loadPosts }));
const viewer = 'did:plc:viewer';
const result = (index: number, cursor: string | null = null): SkyPage => ({
	reviews: [fixture(index)],
	critics: true,
	cursor
});
beforeEach(() => vi.resetAllMocks());

it('uses one heading, scoped popular, critic and latest tabs, and pages the expanded feed', async () => {
	loadPosts
		.mockResolvedValueOnce(result(1, 'rank:20'))
		.mockResolvedValueOnce(result(2))
		.mockResolvedValueOnce(result(3))
		.mockResolvedValueOnce(result(4));
	render(HomePosts, { viewer });
	await expect.element(page.getByText('Sam Rivera')).toBeVisible();
	expect(page.getByRole('heading', { name: 'On Bluesky' }).all()).toHaveLength(1);
	expect(loadPosts).toHaveBeenLastCalledWith(expect.objectContaining({ viewer, sort: 'popular' }));
	expect(document.querySelector('article a[href^="/movie/"]')).not.toBeNull();
	await page.getByRole('button', { name: 'Show all' }).click();
	await page.getByRole('button', { name: 'More reviews' }).click();
	expect(loadPosts).toHaveBeenLastCalledWith({ viewer, sort: 'popular', cursor: 'rank:20' });
	await expect.element(page.getByRole('article')).toHaveLength(2);
	await page.getByRole('tab', { name: 'Critics' }).click();
	await vi.waitFor(() =>
		expect(loadPosts).toHaveBeenLastCalledWith(expect.objectContaining({ viewer, sort: 'critics' }))
	);
	await page.getByRole('button', { name: 'Show less' }).click();
	await page.getByRole('tab', { name: 'Latest' }).click();
	await vi.waitFor(() =>
		expect(loadPosts).toHaveBeenLastCalledWith(expect.objectContaining({ viewer, sort: 'newest' }))
	);
	await expect.element(page.getByText('Lou Ahmed')).toBeVisible();
	expect(page.getByRole('article').all()).toHaveLength(1);
});
it('discards late tab results and lets an anonymous visitor retry a failed tab', async () => {
	const pending = Promise.withResolvers<SkyPage>();
	loadPosts
		.mockReturnValueOnce(pending.promise)
		.mockRejectedValueOnce(new Error('offline'))
		.mockResolvedValueOnce(result(4));
	render(HomePosts, { viewer: null });
	await page.getByRole('tab', { name: 'Latest' }).click();
	await page.getByRole('button', { name: 'Retry' }).click();
	await expect.element(page.getByText('Lou Ahmed')).toBeVisible();
	pending.resolve(result(1));
	await pending.promise;
	await expect.element(page.getByText('Lou Ahmed')).toBeVisible();
	expect(page.getByText('Sam Rivera').all()).toHaveLength(0);
});
