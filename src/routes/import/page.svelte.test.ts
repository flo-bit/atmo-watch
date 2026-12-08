import { page } from 'vitest/browser';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import fixtureUrl from '$lib/letterboxd/fixtures/letterboxd-export.zip?url';
import type { ImportItem } from '$lib/letterboxd/plan';

const mocks = vi.hoisted(() => ({
	match: vi.fn(),
	state: vi.fn(),
	batch: vi.fn()
}));
vi.mock('$lib/letterboxd/import.remote', () => ({
	matchLetterboxdFilms: mocks.match,
	loadImportState: mocks.state,
	importLetterboxdBatch: mocks.batch,
	rememberImported: vi.fn(async () => {})
}));

import ImportPage from './+page.svelte';
import '../layout.css';

const data = { did: 'did:plc:viewer' as const, avatarUrl: undefined };

beforeEach(() => {
	localStorage.clear();
	vi.clearAllMocks();
	let id = 100;
	mocks.match.mockImplementation(async (films: { name: string; year: number | null }[]) =>
		Object.fromEntries(
			films.map((film) => [
				`${film.name.toLocaleLowerCase('en-US')}|${film.year ?? ''}`,
				film.name.startsWith('Zzyzx')
					? null
					: film.name === 'Hancock'
						? { tmdbId: id++, title: 'Hancock Park', doubtful: true }
						: { tmdbId: id++, title: film.name }
			])
		)
	);
	mocks.state.mockResolvedValue({ reviews: [], watched: [], watchlist: [] });
});

async function pickFixture() {
	const bytes = await (await fetch(fixtureUrl)).arrayBuffer();
	const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
	const transfer = new DataTransfer();
	transfer.items.add(new File([bytes], 'letterboxd-export.zip', { type: 'application/zip' }));
	input.files = transfer.files;
	input.dispatchEvent(new Event('change', { bubbles: true }));
}

it('asks signed-out visitors to log in', async () => {
	render(ImportPage, { data: { did: null, avatarUrl: undefined } });
	await expect.element(page.getByRole('button', { name: 'Log in' })).toBeVisible();
});

it('summarizes the export, then imports it in batches', async () => {
	const written: ImportItem[] = [];
	mocks.batch
		.mockResolvedValueOnce({ ok: false, retryAfter: 1 })
		.mockImplementation(async (items: ImportItem[]) => {
			written.push(...items);
			return { ok: true, written: items.length, skipped: 0, failed: 0 };
		});

	render(ImportPage, { data });
	await pickFixture();

	await expect.element(page.getByText('5 diary entries')).toBeVisible();
	await expect.element(page.getByText('2 reviews with text')).toBeVisible();
	await expect.element(page.getByText('1 rating', { exact: true })).toBeVisible();
	await expect.element(page.getByText('2 watched films')).toBeVisible();
	await expect.element(page.getByText('2 films', { exact: true })).toBeVisible();
	await expect.element(page.getByText('2 liked films')).toBeVisible();
	await expect.element(page.getByText('3 favourites')).toBeVisible();
	await expect.element(page.getByText('Comfort films')).toBeVisible();
	await expect.element(page.getByText('list, 3 films')).toBeVisible();
	await expect.element(page.getByText(/1 favourite not in the export/)).toBeVisible();
	// One film not found, one matched by a guess.
	await expect.element(page.getByText('2 films to check')).toBeVisible();
	await expect.element(page.getByText('Not found', { exact: true })).toBeVisible();
	await expect.element(page.getByText('→ Hancock Park')).toBeVisible();

	await page.getByRole('button', { name: 'Import 18 entries' }).click();
	await expect.element(page.getByText('Done. 20 entries imported.')).toBeVisible();
	await expect.element(page.getByRole('link', { name: 'Diary' })).toBeVisible();
	await expect.element(page.getByRole('link', { name: 'Lists' })).toBeVisible();
	expect(written).toHaveLength(20);
	expect(mocks.batch).toHaveBeenCalledTimes(2);
	expect(localStorage.getItem('atmo-watch:letterboxd-import')).toBeNull();
});

it('offers to continue an import that stopped', async () => {
	mocks.batch.mockRejectedValueOnce(new Error('offline'));
	render(ImportPage, { data });
	await pickFixture();
	await page.getByRole('button', { name: 'Import 18 entries' }).click();
	await expect.element(page.getByText(/An import stopped at 0 of\s+20\./)).toBeVisible();

	mocks.batch.mockImplementation(async (items: ImportItem[]) => ({
		ok: true,
		written: items.length,
		skipped: 0,
		failed: 0
	}));
	await page.getByRole('button', { name: 'Continue' }).click();
	await expect.element(page.getByText('Done. 20 entries imported.')).toBeVisible();
});

it('lets a film be matched by hand or skipped', async () => {
	const written: ImportItem[] = [];
	mocks.batch.mockImplementation(async (items: ImportItem[]) => {
		written.push(...items);
		return { ok: true, written: items.length, skipped: 0, failed: 0 };
	});
	const realFetch = window.fetch;
	vi.spyOn(window, 'fetch').mockImplementation(async (input, init) =>
		String(input).startsWith('/api/search')
			? new Response(
					JSON.stringify([
						{ tmdbId: 1, creativeWorkType: 'tv_show', title: 'Zzyzx Show', poster: null },
						{
							tmdbId: 4242,
							creativeWorkType: 'movie',
							title: 'Zzyzx',
							poster: { source: 'tmdb', path: '/z.jpg' }
						}
					])
				)
			: realFetch(input, init)
	);
	render(ImportPage, { data });
	await pickFixture();

	await page.getByRole('button', { name: 'Find' }).click();
	// Only films are offered.
	await expect.element(page.getByText('Zzyzx', { exact: true })).toBeVisible();
	expect(page.getByText('Zzyzx Show').elements()).toHaveLength(0);
	await page.getByText('Zzyzx', { exact: true }).click();
	await expect.element(page.getByText('→ Zzyzx')).toBeVisible();

	// Skip the guessed match.
	await page.getByRole('button', { name: 'Skip' }).click();
	await expect.element(page.getByText('Skipped', { exact: true })).toBeVisible();

	await page.getByRole('button', { name: /^Import \d+ entries$/ }).click();
	await expect.element(page.getByText(/^Done\./)).toBeVisible();
	expect(written.some((item) => 'tmdbId' in item && item.tmdbId === 4242)).toBe(true);
	expect(written.some((item) => 'title' in item && item.title === 'Hancock Park')).toBe(false);
	// The choices are kept for the next run.
	expect(JSON.parse(localStorage.getItem('atmo-watch:letterboxd-matches')!)).toMatchObject({
		'zzyzx unmatchable film|1888': { tmdbId: 4242, manual: true }
	});
});
