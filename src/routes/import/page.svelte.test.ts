import { page } from 'vitest/browser';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import fixtureUrl from '$lib/letterboxd/fixtures/letterboxd-export.zip?url';
import type { ImportItem } from '$lib/letterboxd/plan';
import { importRkey } from '$lib/letterboxd/keys';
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
type MatchBatch = { films: { name: string; year: number | null }[] };
type WriteBatch = { items: ImportItem[] };

beforeEach(() => {
	localStorage.clear();
	vi.clearAllMocks();
	let id = 100;
	mocks.match.mockImplementation(async ({ films }: MatchBatch) =>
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
	mocks.state.mockResolvedValue({ head: 'head', reviews: [], watched: [], watchlist: [] });
});

async function pickFixture() {
	const bytes = await (await fetch(fixtureUrl)).arrayBuffer();
	const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
	const transfer = new DataTransfer();
	transfer.items.add(new File([bytes], 'letterboxd-export.zip', { type: 'application/zip' }));
	input.files = transfer.files;
	input.dispatchEvent(new Event('change', { bubbles: true }));
}

it('stops after unmount during a rate limit without saving the job', async () => {
	mocks.batch.mockResolvedValueOnce({ ok: false, retryAfter: 0.3 });
	const view = render(ImportPage, { data });
	await pickFixture();
	await page.getByRole('button', { name: 'Import 18 entries' }).click();
	await vi.waitFor(() => expect(mocks.batch).toHaveBeenCalledOnce());
	await view.unmount();
	render(ImportPage, { data: { ...data, did: 'did:plc:other' } });
	await new Promise((resolve) => setTimeout(resolve, 400));
	expect(mocks.batch).toHaveBeenCalledOnce();
	expect(localStorage.getItem(`atmo-watch:letterboxd-import:${data.did}`)).toBeNull();
});

it('removes only the obsolete importer checkpoint, not drafts or choices', async () => {
	const old = 'atmo-watch:letterboxd-import';
	const keep = [
		'atmo-watch:review-draft',
		`atmo-watch:letterboxd-matches-v2:${data.did}`,
		'atmo-watch:letterboxd-skipped'
	];
	localStorage.setItem(old, JSON.stringify({ items: [{ text: 'review' }] }));
	for (const key of keep) localStorage.setItem(key, '[]');
	render(ImportPage, { data });
	await vi.waitFor(() => expect(localStorage.getItem(old)).toBeNull());
	for (const key of keep) expect(localStorage.getItem(key)).toBe('[]');
});

it('waits and retries a rate-limited preview without writing', async () => {
	mocks.state.mockResolvedValueOnce({ retryAfter: 0.1 });
	render(ImportPage, { data });
	await pickFixture();
	await expect.element(page.getByRole('button', { name: 'Import 18 entries' })).toBeVisible();
	expect(mocks.state).toHaveBeenCalledTimes(2);
	expect(mocks.batch).not.toHaveBeenCalled();
});

it('asks signed-out visitors to log in', async () => {
	render(ImportPage, { data: { did: null, avatarUrl: undefined } });
	await expect.element(page.getByRole('button', { name: 'Log in' })).toBeVisible();
});

it('summarizes the export, then imports it in batches', async () => {
	const written: ImportItem[] = [];
	mocks.batch
		.mockResolvedValueOnce({ ok: false, retryAfter: 1 })
		.mockImplementation(async ({ items }: WriteBatch) => {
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
	expect(localStorage.getItem(`atmo-watch:letterboxd-import:${data.did}`)).toBeNull();
	expect(mocks.state).toHaveBeenCalledWith({ expectedDid: data.did });
	expect(mocks.batch.mock.calls[0]).toEqual(mocks.batch.mock.calls[1]);
});

it('reads the library and asks for confirmation again after a lost response', async () => {
	mocks.batch.mockRejectedValueOnce(new Error('offline'));
	render(ImportPage, { data });
	await pickFixture();
	await page.getByRole('button', { name: 'Import 18 entries' }).click();
	await expect.element(page.getByText(/Import interrupted/)).toBeVisible();
	mocks.state.mockResolvedValueOnce({
		head: 'next',
		reviews: [],
		watched: [],
		watchlist: [],
		rkeys: [importRkey(mocks.batch.mock.calls[0][0].items[0])]
	});
	await page.getByRole('button', { name: 'Retry' }).click();
	const button = page.getByRole('button', { name: 'Import 17 entries' });
	await expect.element(button).toBeVisible();
	expect(mocks.batch).toHaveBeenCalledOnce();
	mocks.batch.mockResolvedValueOnce({ ok: true, written: 17, failed: 0, head: 'done' });
	await button.click();
	await expect.element(page.getByText('Done. 17 entries imported.')).toBeVisible();
	expect(mocks.batch.mock.calls[1][0]).toMatchObject({ head: 'next', expectedDid: data.did });
});

it('lets a film be matched by hand or skipped', async () => {
	const written: ImportItem[] = [];
	mocks.batch.mockImplementation(async ({ items }: WriteBatch) => {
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
	expect(
		JSON.parse(localStorage.getItem(`atmo-watch:letterboxd-matches-v2:${data.did}`)!)
	).toMatchObject({
		'zzyzx unmatchable film|1888': { tmdbId: 1, creativeWorkType: 'tv_show', manual: true }
	});
});

it('does not adopt unscoped manual choices from a shared browser', async () => {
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
	const asked = mocks.match.mock.calls.flatMap(([{ films }]) =>
		(films as { name: string }[]).map((film) => film.name)
	);
	expect(asked).toContain('The Matrix');
	expect(asked).toContain('Zzyzx Unmatchable Film');
});
