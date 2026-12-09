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
	// Films and shows are offered (Letterboxd lists some miniseries as films).
	await expect.element(page.getByText('Zzyzx', { exact: true })).toBeVisible();
	await page.getByText('Zzyzx Show').click();
	await expect.element(page.getByText('→ Zzyzx Show')).toBeVisible();

	// Skip the guessed match.
	await page.getByRole('button', { name: 'Skip' }).click();
	await expect.element(page.getByText('Skipped', { exact: true })).toBeVisible();

	await page.getByRole('button', { name: /^Import \d+ entries$/ }).click();
	await expect.element(page.getByText(/^Done\./)).toBeVisible();
	expect(written).toContainEqual(
		expect.objectContaining({ tmdbId: 1, creativeWorkType: 'tv_show', title: 'Zzyzx Show' })
	);
	expect(written.some((item) => 'title' in item && item.title === 'Hancock Park')).toBe(false);
	// The choices are kept for the next run.
	expect(JSON.parse(localStorage.getItem('atmo-watch:letterboxd-matches-v2')!)).toMatchObject({
		'zzyzx unmatchable film|1888': { tmdbId: 1, creativeWorkType: 'tv_show', manual: true }
	});
});

it('finds films again after matching improved, keeping matches picked by hand', async () => {
	localStorage.setItem(
		'atmo-watch:letterboxd-matches',
		JSON.stringify({
			'zzyzx unmatchable film|1888': { tmdbId: 7, title: 'Mine', manual: true },
			'the matrix|1999': { tmdbId: 1, title: 'Old guess', doubtful: true }
		})
	);
	render(ImportPage, { data });
	await pickFixture();
	await expect.element(page.getByRole('button', { name: /^Import/ })).toBeVisible();
	const asked = mocks.match.mock.calls.flatMap(([films]) =>
		(films as { name: string }[]).map((film) => film.name)
	);
	expect(asked).toContain('The Matrix');
	expect(asked).not.toContain('Zzyzx Unmatchable Film');
	expect(localStorage.getItem('atmo-watch:letterboxd-matches')).toBeNull();
});

it('says how many earlier matches a re-run corrects and ratings it updates', async () => {
	mocks.match.mockImplementation(async (films: { name: string; year: number | null }[]) =>
		Object.fromEntries(
			films.map((film) => [
				`${film.name.toLocaleLowerCase('en-US')}|${film.year ?? ''}`,
				film.name === 'The Matrix'
					? { tmdbId: 603, title: 'The Matrix' }
					: film.name === 'Spirited Away'
						? { tmdbId: 129, title: 'Spirited Away' }
						: null
			])
		)
	);
	mocks.state.mockResolvedValue({
		reviews: ['603|2024-02-10'],
		watched: ['999'],
		watchlist: [],
		imported: ['3kwatched'],
		rkeys: ['3kwatched'],
		importedRecords: [
			{
				rkey: '3kwatched',
				uri: 'at://did:plc:viewer/social.popfeed.feed.listItem/3kwatched',
				slot: 'watched',
				tmdbId: '999',
				creativeWorkType: 'movie',
				title: 'Spirited Away Again',
				date: '2022-12-30'
			}
		]
	});
	render(ImportPage, { data });
	await pickFixture();
	await expect.element(page.getByText('1 earlier match corrected.')).toBeVisible();
});
