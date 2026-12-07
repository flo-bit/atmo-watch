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
	importLetterboxdBatch: mocks.batch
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
				film.name.startsWith('Zzyzx') ? null : { tmdbId: id++, title: film.name }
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
	await expect.element(page.getByText('1 rating without a diary entry')).toBeVisible();
	await expect.element(page.getByText('2 films marked as watched')).toBeVisible();
	await expect.element(page.getByText('2 watchlist films')).toBeVisible();
	await expect.element(page.getByText('1 film not found, will be skipped')).toBeVisible();
	await expect.element(page.getByText('2 liked films')).toBeVisible();
	await expect.element(page.getByText('3 favourite films')).toBeVisible();
	await expect.element(page.getByText('List “Comfort films” with 3 films')).toBeVisible();
	await expect.element(page.getByText(/1 favourite film not in the export/)).toBeVisible();

	await page.getByRole('button', { name: 'Import' }).click();
	await expect.element(page.getByText('Done. 20 entries imported.')).toBeVisible();
	expect(written).toHaveLength(20);
	expect(mocks.batch).toHaveBeenCalledTimes(2);
	expect(localStorage.getItem('atmo-watch:letterboxd-import')).toBeNull();
});

it('offers to continue an import that stopped', async () => {
	mocks.batch.mockRejectedValueOnce(new Error('offline'));
	render(ImportPage, { data });
	await pickFixture();
	await page.getByRole('button', { name: 'Import' }).click();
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
