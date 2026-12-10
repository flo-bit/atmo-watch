import { page } from 'vitest/browser';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import FavoriteFilms from './FavoriteFilms.svelte';
import '../../routes/layout.css';

const { saveFavorites, invalidateAll } = vi.hoisted(() => ({
	saveFavorites: vi.fn(),
	invalidateAll: vi.fn()
}));
vi.mock('$lib/list-write.remote', () => ({ saveFavorites }));
vi.mock('$app/navigation', () => ({ invalidateAll, goto: vi.fn() }));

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

it('lets the owner fill, reorder and save the four slots', async () => {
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
