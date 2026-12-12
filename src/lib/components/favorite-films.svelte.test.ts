import { page } from 'vitest/browser';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import FavoriteFilms from './FavoriteFilms.svelte';
import '../../routes/layout.css';

const { saveFavorites, loadFavoriteDraft, invalidateAll } = vi.hoisted(() => ({
	loadFavoriteDraft: vi.fn(),
	saveFavorites: vi.fn(),
	invalidateAll: vi.fn()
}));
vi.mock('$lib/list-write.remote', () => ({ saveFavorites, loadFavoriteDraft }));
vi.mock('$app/navigation', () => ({
	invalidateAll,
	goto: vi.fn(),
	preloadCode: vi.fn(),
	preloadData: vi.fn()
}));

const poster = (id: number) => ({
	source: 'remote' as const,
	url: `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="2" height="3"><rect width="2" height="3" fill="%23${id}${id}${id}"/></svg>`
});
const film = (tmdbId: number, title: string) => ({
	creativeWorkType: 'movie' as const,
	tmdbId,
	title,
	poster: poster(tmdbId)
});

beforeEach(() => {
	vi.clearAllMocks();
	saveFavorites.mockResolvedValue({ uri: 'at://list' });
	loadFavoriteDraft.mockResolvedValue({ expected: { list: null, visible: [] }, items: [] });
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json([film(9, 'Paris, Texas')]))
	);
});

it('shows favourites read-only and hides an empty row for others', async () => {
	const { rerender } = render(FavoriteFilms, { favorites: [film(1, 'Alien')] });
	await expect.element(page.getByRole('link', { name: 'Alien' })).toBeVisible();
	expect(page.getByRole('button', { name: 'edit' }).elements()).toHaveLength(0);

	await rerender({ favorites: [] });
	expect(page.getByRole('heading', { name: 'Favorites' }).elements()).toHaveLength(0);
	expect(page.getByRole('button').elements()).toHaveLength(0);
});

it('offers a small prompt to an owner without favourites', async () => {
	render(FavoriteFilms, { favorites: [], editable: true, did: 'did:plc:viewer' });
	await page.getByRole('button', { name: '+ Add favorite films' }).click();
	await expect.element(page.getByRole('button', { name: 'Choose film 1' })).toBeVisible();
});

it('closes the editor when the owner signs out', async () => {
	const { rerender } = render(FavoriteFilms, {
		favorites: [],
		editable: true,
		did: 'did:plc:viewer'
	});
	await page.getByRole('button', { name: '+ Add favorite films' }).click();
	const editor = page.getByRole('region', { name: 'Edit favorite films' });
	await expect.element(editor).toBeVisible();
	await rerender({ editable: false, did: null });
	await expect.element(editor).not.toBeInTheDocument();
});

it('shows remote conflicts and requires a fresh draft before retrying', async () => {
	const expected = {
		list: { uri: 'list', cid: 'cid' },
		visible: [{ uri: 'entry', cid: 'cid', creativeWorkType: 'movie', tmdbId: 2 }]
	};
	loadFavoriteDraft.mockResolvedValue({ expected, items: [film(2, 'Heat')] });
	saveFavorites.mockRejectedValueOnce({
		status: 409,
		body: { message: 'Your favorites changed.' }
	});
	render(FavoriteFilms, { favorites: [film(1, 'Alien')], editable: true, did: 'did:plc:viewer' });
	await page.getByRole('button', { name: 'edit' }).click();
	await expect.element(page.getByRole('button', { name: 'Replace Heat' })).toBeVisible();
	await page.getByRole('button', { name: 'save' }).click();
	await expect.element(page.getByRole('alert')).toHaveTextContent('Your favorites changed.');
	expect(saveFavorites.mock.calls[0][0].expected).toEqual(expected);
	expect(page.getByRole('button', { name: 'save' }).elements()).toHaveLength(0);
	await page.getByRole('button', { name: 'reload' }).click();
	expect(loadFavoriteDraft).toHaveBeenCalledTimes(2);
	expect(saveFavorites).toHaveBeenCalledTimes(1);
});

it('lets the owner fill, reorder and save the four slots', async () => {
	loadFavoriteDraft.mockResolvedValue({
		expected: { list: null, visible: [] },
		items: [film(1, 'Alien'), film(2, 'Heat')]
	});
	render(FavoriteFilms, {
		favorites: [film(1, 'Alien'), film(2, 'Heat')],
		editable: true,
		did: 'did:plc:viewer'
	});
	await page.getByRole('button', { name: 'edit' }).click();
	await page.getByRole('button', { name: 'Move Heat left' }).click();

	await page.getByRole('button', { name: 'Choose film 4' }).click();
	await page.getByPlaceholder('Search a film for slot 4…').fill('paris');
	await page.getByRole('option', { name: /Paris, Texas/ }).click();
	await expect.element(page.getByRole('button', { name: 'Replace Paris, Texas' })).toBeVisible();

	await page.getByRole('button', { name: 'save' }).click();
	await expect.poll(() => saveFavorites.mock.calls.length).toBe(1);
	expect(
		saveFavorites.mock.calls[0][0].items.map((item: { tmdbId: number }) => item.tmdbId)
	).toEqual([2, 1, 9]);
	expect(invalidateAll).toHaveBeenCalled();
});
