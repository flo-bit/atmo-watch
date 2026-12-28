import { page } from 'vitest/browser';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import fixtureUrl from '$lib/letterboxd/fixtures/letterboxd-export.zip?url';
import type { ImportItem } from '$lib/letterboxd/plan';
import { importRkey, itemFingerprint } from '$lib/letterboxd/keys';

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

it('only resumes the original plan on confirmation and stops after unmount during a 429', async () => {
	const key = `atmo-watch:letterboxd-import:${data.did}`;
	const items = Array.from({ length: 26 }, (_, tmdbId) => ({
		kind: 'watched',
		tmdbId,
		source: `watched:${tmdbId}`
	}));
	localStorage.setItem(
		key,
		JSON.stringify({ id: 'one', did: data.did, items, done: 0, written: 0, failed: 0, lists: 0 })
	);
	mocks.batch
		.mockResolvedValueOnce({ ok: true, written: 25, updated: 0, failed: 0 })
		.mockResolvedValueOnce({ ok: false, retryAfter: 0.3 });
	const view = render(ImportPage, { data });
	expect(mocks.batch).not.toHaveBeenCalled();
	await page.getByRole('button', { name: 'Continue' }).click();
	await vi.waitFor(() => expect(mocks.batch).toHaveBeenCalledTimes(2));
	await view.unmount();
	render(ImportPage, { data: { ...data, did: 'did:plc:other' } });
	await new Promise((resolve) => setTimeout(resolve, 400));
	expect(mocks.batch).toHaveBeenCalledTimes(2);
	expect(mocks.batch).toHaveBeenLastCalledWith({ expectedDid: data.did, items: items.slice(25) });
	expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ done: 25 });
	await expect.element(page.getByRole('button', { name: 'Continue' })).not.toBeInTheDocument();
});

it('does not erase a newer same-account checkpoint while an older batch is in flight', async () => {
	const key = `atmo-watch:letterboxd-import:${data.did}`;
	const job = {
		id: 'old',
		did: data.did,
		items: [{ kind: 'watched', source: 'watched:one' }],
		done: 0,
		written: 0,
		failed: 0,
		lists: 0
	};
	localStorage.setItem(key, JSON.stringify(job));
	mocks.batch.mockImplementationOnce(async () => {
		localStorage.setItem(key, JSON.stringify({ ...job, id: 'other' }));
		return { ok: true, written: 1, updated: 0, failed: 0 };
	});
	render(ImportPage, { data });
	await page.getByRole('button', { name: 'Continue' }).click();
	await vi.waitFor(() => expect(mocks.batch).toHaveBeenCalledOnce());
	expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ id: 'other' });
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

it('offers to continue an import that stopped', async () => {
	mocks.batch.mockRejectedValueOnce(new Error('offline'));
	render(ImportPage, { data });
	await pickFixture();
	await page.getByRole('button', { name: 'Import 18 entries' }).click();
	await expect.element(page.getByText(/An import stopped at 0 of\s+20\./)).toBeVisible();

	mocks.batch.mockImplementation(async ({ items }: WriteBatch) => ({
		ok: true,
		written: items.length,
		skipped: 0,
		failed: 0
	}));
	await page.getByRole('button', { name: 'Continue' }).click();
	await expect.element(page.getByText('Done. 20 entries imported.')).toBeVisible();
});

it('makes room for the checkpoint without dropping manual choices and reports unconfirmed titles', async () => {
	const cache = `atmo-watch:letterboxd-matches-v2:${data.did}`;
	const manual = { tmdbId: 7, title: 'Mine', manual: true };
	localStorage.setItem(cache, JSON.stringify({ custom: manual }));
	render(ImportPage, { data });
	await pickFixture();
	const start = page.getByRole('button', { name: 'Import 18 entries' });
	await expect.element(start).toBeVisible();
	const set = Storage.prototype.setItem;
	const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
		this: Storage,
		key,
		value
	) {
		if (
			key.includes('letterboxd-import:') &&
			Object.keys(JSON.parse(localStorage.getItem(cache)!)).length > 1
		)
			throw new DOMException('full', 'QuotaExceededError');
		set.call(this, key, value);
	});
	try {
		mocks.batch.mockResolvedValueOnce({
			ok: true,
			written: 17,
			skipped: 1,
			failed: 0,
			leftOut: ['Uncertain film']
		});
		await start.click();
		await expect.element(page.getByText('1 entry skipped during import.')).toBeVisible();
		await expect.element(page.getByText(/Check your library.*Uncertain film/)).toBeVisible();
		expect(JSON.parse(localStorage.getItem(cache)!)).toEqual({ custom: manual });
	} finally {
		spy.mockRestore();
	}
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

it('says how many earlier matches a re-run corrects and which changed ones it leaves', async () => {
	mocks.match.mockImplementation(async ({ films }: MatchBatch) =>
		Object.fromEntries(
			films.map((film) => [
				`${film.name.toLocaleLowerCase('en-US')}|${film.year ?? ''}`,
				film.name === 'Spirited Away'
					? { tmdbId: 129, title: 'Spirited Away', seen: ['129', '999'] }
					: film.name === 'Seven Samurai'
						? { tmdbId: 346, title: 'Seven Samurai', seen: ['346', '998'] }
						: null
			])
		)
	);
	// The earlier import put film 999 where Spirited Away is (watched, 2022-12-30)
	// and film 998 on the watchlist where Seven Samurai is; the second was edited since.
	const watched = importRkey({ kind: 'watched', tmdbId: 999, date: '2022-12-30' });
	const watchlist = importRkey({ kind: 'watchlist', tmdbId: 998, date: '2024-02-01' });
	const at = (date: string) => `${date}T12:00:00.000Z`;
	mocks.state.mockResolvedValue({
		reviews: [],
		watched: ['999'],
		watchlist: ['998'],
		imported: [watched, watchlist],
		rkeys: [watched, watchlist],
		importedRecords: [
			{
				verified: true,
				source: 'watched:1Zk8',
				rkey: watched,
				uri: `at://did:plc:viewer/social.popfeed.feed.listItem/${watched}`,
				slot: 'watched',
				tmdbId: '999',
				creativeWorkType: 'movie',
				title: 'Spirited',
				date: '2022-12-30',
				fingerprint: itemFingerprint({ addedAt: at('2022-12-30'), completedAt: at('2022-12-30') })
			},
			{
				rkey: watchlist,
				uri: `at://did:plc:viewer/social.popfeed.feed.listItem/${watchlist}`,
				slot: 'watchlist',
				tmdbId: '998',
				creativeWorkType: 'movie',
				title: 'Samurai',
				date: '2024-02-01',
				fingerprint: itemFingerprint({ addedAt: at('2024-02-01'), description: 'mine' })
			}
		]
	});
	render(ImportPage, { data });
	await pickFixture();
	await expect.element(page.getByText('1 earlier match corrected.')).toBeVisible();
	await expect
		.element(page.getByText('1 edited or unverified entry left unchanged.'))
		.toBeVisible();
	await page.getByText('Review skipped titles').click();
	await expect.element(page.getByText('Seven Samurai', { exact: true })).toBeVisible();
});
