<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { Button, Icon } from '@atmo-dev/kit';
	import { FileArchive, LoaderCircle } from '@sketchyicons/svelte';
	import Container from '$lib/components/Container.svelte';
	import SearchCommand from '$lib/components/SearchCommand.svelte';
	import { type MediaSummary, posterUrl } from '@atmo-dev/kit/watch-data';
	import { loginDialog } from '$lib/login.svelte';
	import {
		filmKey,
		LetterboxdExportError,
		readLetterboxdExport,
		type LetterboxdExport,
		type LetterboxdFilm
	} from '$lib/letterboxd/export';
	import {
		importLetterboxdBatch,
		loadImportState,
		matchLetterboxdFilms,
		rememberImported
	} from '$lib/letterboxd/import.remote';
	import {
		exportFilms,
		IMPORT_BATCH_SIZE,
		MATCH_BATCH_SIZE,
		MAX_LIST_ITEMS,
		mediaId,
		planImport,
		REMEMBER_BATCH_SIZE,
		type ExistingState,
		type FilmMatch,
		type ImportItem,
		type ImportPlan
	} from '$lib/letterboxd/plan';
	import { cn } from '$lib/utils';
	import PosterStrip from './PosterStrip.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	type Totals = {
		written: number;
		updated?: number;
		failed: number;
		lists: number;
		skipped?: number;
		leftOut?: string[];
	};
	type Job = Totals & { id: string; did: string; items: ImportItem[]; done: number };
	type Loaded = {
		parsed: LetterboxdExport;
		films: LetterboxdFilm[];
		matches: Record<string, FilmMatch | null>;
		existing: ExistingState;
	};
	type Step =
		| { name: 'pick' }
		| { name: 'reading' }
		| { name: 'matching'; done: number; total: number }
		| { name: 'review' }
		| { name: 'importing'; done: number; total: number; current: string; waitUntil?: number }
		| { name: 'finished'; totals: Totals };

	// The layout remounts on account changes. Never retarget work already in flight.
	const expectedDid = untrack(() => data.did);
	const JOB_KEY = `atmo-watch:letterboxd-import:${expectedDid}`;
	const MATCH_KEY = `atmo-watch:letterboxd-matches-v2:${expectedDid}`;
	const SKIP_KEY = `atmo-watch:letterboxd-skipped:${expectedDid}`;
	let mounted = false;
	const active = () => mounted && expectedDid === data.did;
	/** Matching batches in flight at once. */
	const MATCH_PARALLEL = 3;

	let step = $state<Step>({ name: 'pick' });
	let problem = $state<{ message: string; retry?: () => void } | null>(null);
	let pending = $state<Job | null>(null);
	let now = $state(Date.now());
	let dragging = $state(false);
	let loaded = $state.raw<Loaded | null>(null);
	/** Matches picked by hand, by film key. */
	let picked = $state<Record<string, FilmMatch>>({});
	let skipped = $state<string[]>([]);
	/** The film whose match is being changed. */
	let fixing = $state<string | null>(null);
	let lastFile = $state.raw<File | null>(null);

	const plan = $derived.by(() => {
		if (!loaded) return null;
		const matches = { ...loaded.matches, ...picked };
		return planImport(loaded.parsed, matches, loaded.existing, new Set(skipped));
	});

	type CheckRow = {
		key: string;
		film: LetterboxdFilm;
		match: FilmMatch | null;
		state: 'missing' | 'guess' | 'picked' | 'skipped';
	};

	/** Films without a match, matches that are a best guess, and what was changed by hand. */
	const toCheck = $derived.by((): CheckRow[] => {
		if (!loaded || !plan) return [];
		const unmatched = new Set(plan.unmatched.map(filmKey));
		const { matches } = loaded;
		return loaded.films.flatMap((film): CheckRow[] => {
			const key = filmKey(film);
			const match = picked[key] ?? matches[key] ?? null;
			if (unmatched.has(key)) return [{ key, film, match: null, state: 'missing' }];
			if (picked[key]) return [{ key, film, match, state: 'picked' }];
			if (skipped.includes(key)) return [{ key, film, match, state: 'skipped' }];
			if (match?.doubtful) return [{ key, film, match, state: 'guess' }];
			return [];
		});
	});

	// Each step starts at the top; the summary before it can be long.
	let shownStep = '';
	$effect(() => {
		if (step.name !== shownStep && shownStep) window.scrollTo({ top: 0 });
		shownStep = step.name;
	});

	function readJson<T>(key: string): T | null {
		try {
			const raw = localStorage.getItem(key);
			return raw ? (JSON.parse(raw) as T) : null;
		} catch {
			return null;
		}
	}

	function writeJson(key: string, value: unknown) {
		try {
			localStorage.setItem(key, JSON.stringify(value));
			return true;
		} catch {
			return false;
		}
	}

	onMount(() => {
		mounted = true;
		// Old jobs and choices have no trustworthy destination binding. Start from a fresh preview.
		const job = readJson<Job>(JOB_KEY);
		if (job?.id && job.did === expectedDid && job.done < job.items.length) pending = job;
		skipped = readJson<string[]>(SKIP_KEY) ?? [];
		const timer = setInterval(() => (now = Date.now()), 1000);
		return () => {
			mounted = false;
			clearInterval(timer);
		};
	});

	function failure(cause: unknown, fallback: string) {
		if (cause instanceof LetterboxdExportError) return cause.message;
		const status = (cause as { status?: unknown })?.status;
		if (status === 409) return 'Check your account and library before continuing.';
		if (status === 401) return 'Your session ended. Log in again, then retry.';
		return fallback;
	}

	async function open(file: File | undefined) {
		if (!file) return;
		if (!file.name.toLowerCase().endsWith('.zip') && file.type !== 'application/zip') {
			problem = { message: 'Pick the .zip file from Letterboxd.' };
			return;
		}
		lastFile = file;
		problem = null;
		step = { name: 'reading' };
		let parsed: LetterboxdExport;
		try {
			parsed = await readLetterboxdExport(await file.arrayBuffer());
		} catch (cause) {
			step = { name: 'pick' };
			problem = { message: failure(cause, 'Could not read this file.') };
			return;
		}
		await match(parsed);
	}

	async function match(parsed: LetterboxdExport) {
		if (!expectedDid || !active()) return;
		problem = null;
		const films = exportFilms(parsed);
		const cached = readJson<Record<string, FilmMatch | null>>(MATCH_KEY) ?? {};
		const matches: Record<string, FilmMatch | null> = {};
		const hand: Record<string, FilmMatch> = {};
		const missing = films.filter((film) => {
			const key = filmKey(film);
			const hit = cached[key];
			if (hit?.manual) hand[key] = hit;
			else if (hit) matches[key] = hit;
			return !hit;
		});

		try {
			let done = films.length - missing.length;
			step = { name: 'matching', done, total: films.length };
			const batches: LetterboxdFilm[][] = [];
			for (let index = 0; index < missing.length; index += MATCH_BATCH_SIZE) {
				batches.push(missing.slice(index, index + MATCH_BATCH_SIZE));
			}
			let next = 0;
			await Promise.all(
				Array.from({ length: Math.min(MATCH_PARALLEL, batches.length) }, async () => {
					while (active() && next < batches.length) {
						const batch = batches[next++];
						Object.assign(matches, await matchLetterboxdFilms({ expectedDid, films: batch }));
						if (!active()) return;
						done += batch.length;
						step = { name: 'matching', done, total: films.length };
						writeJson(MATCH_KEY, { ...cached, ...matches });
					}
				})
			);

			if (!active()) return;
			const existing = await loadImportState({ expectedDid });
			if (!active()) return;
			picked = hand;
			fixing = null;
			loaded = { parsed, films, matches, existing };
			step = { name: 'review' };
		} catch (cause) {
			step = { name: 'pick' };
			problem = {
				message: failure(cause, 'Could not match your films. Check your connection and retry.'),
				retry: () => match(parsed)
			};
		}
	}

	function pickMatch(key: string, item: MediaSummary) {
		const previous = picked[key] ?? loaded?.matches[key];
		const chosen: FilmMatch = {
			...(previous ? { seen: [...new Set([...(previous.seen ?? []), mediaId(previous)])] } : {}),
			tmdbId: item.tmdbId,
			title: item.title,
			...(item.creativeWorkType === 'tv_show' ? { creativeWorkType: 'tv_show' as const } : {}),
			...(item.poster ? { posterUrl: posterUrl(item.poster, 'w500') } : {}),
			manual: true
		};
		picked = { ...picked, [key]: chosen };
		skipped = skipped.filter((other) => other !== key);
		fixing = null;
		saveChoices();
	}

	function withoutPick(key: string) {
		return Object.fromEntries(Object.entries(picked).filter(([other]) => other !== key));
	}

	function skipFilm(key: string) {
		picked = withoutPick(key);
		if (!skipped.includes(key)) skipped = [...skipped, key];
		fixing = null;
		saveChoices();
	}

	function undo(key: string) {
		picked = withoutPick(key);
		skipped = skipped.filter((other) => other !== key);
		saveChoices();
	}

	/** Hand-picked matches and skips are kept for the next run. */
	function saveChoices() {
		const cached = readJson<Record<string, FilmMatch | null>>(MATCH_KEY) ?? {};
		for (const [key, value] of Object.entries(cached)) {
			if (value?.manual && !picked[key]) cached[key] = loaded?.matches[key] ?? null;
		}
		writeJson(MATCH_KEY, { ...cached, ...picked });
		writeJson(SKIP_KEY, skipped);
	}

	const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

	const STEP_LABELS: Record<ImportItem['kind'], string> = {
		review: 'Diary',
		rating: 'Ratings',
		watched: 'Watched films',
		watchlist: 'Watchlist',
		liked: 'Liked films',
		list: 'Lists',
		listItem: 'Lists'
	};

	function currentStep(item: ImportItem | undefined) {
		if (!item) return '';
		if ('list' in item && item.list.listType === 'favorites') return 'Favourites';
		return STEP_LABELS[item.kind];
	}

	function changedJob() {
		pending = null;
		step = { name: 'pick' };
		problem = { message: 'Another tab changed this import. Reload before continuing.' };
	}

	async function run(job: Job, fresh = false) {
		if (!active() || job.did !== expectedDid) return;
		if (!navigator.locks) return processJob(job, fresh);
		await navigator.locks.request(JOB_KEY, { ifAvailable: true }, (lock) => {
			if (!lock) return changedJob();
			return processJob(job, fresh);
		});
	}

	async function processJob(job: Job, fresh: boolean) {
		pending = null;
		problem = null;
		let checkpoint = job.done;
		function ownsCheckpoint() {
			const saved = readJson<Job>(JOB_KEY);
			return fresh ? !saved : saved?.id === job.id && saved.done === checkpoint;
		}
		while (job.done < job.items.length) {
			if (!active()) return;
			if (!ownsCheckpoint()) return changedJob();
			let saved = writeJson(JOB_KEY, job);
			if (!saved) {
				// Make room for a large checkpoint before refusing to start. Only
				// automatic matches are disposable, never manual choices or skips.
				const cache = readJson<Record<string, FilmMatch | null>>(MATCH_KEY);
				if (cache) {
					writeJson(
						MATCH_KEY,
						Object.fromEntries(Object.entries(cache).filter(([, hit]) => hit?.manual))
					);
					if (!ownsCheckpoint()) return changedJob();
					saved = writeJson(JOB_KEY, job);
				}
			}
			if (!saved) {
				pending = fresh ? null : readJson<Job>(JOB_KEY);
				step = { name: 'pick' };
				problem = {
					retry: () => run(job, fresh),
					message: 'Progress could not be saved. Allow storage or free space before continuing.'
				};
				return;
			}
			fresh = false;
			checkpoint = job.done;
			const batch = job.items.slice(job.done, job.done + IMPORT_BATCH_SIZE);
			const progress = {
				name: 'importing' as const,
				done: job.done,
				total: job.items.length,
				current: currentStep(batch[0])
			};
			step = progress;
			let result: Awaited<ReturnType<typeof importLetterboxdBatch>>;
			try {
				const items = batch.map((item) => {
					if (item.kind === 'list') return item;
					if (!item.source) throw new Error('Missing import source');
					return { ...item, source: item.source };
				});
				result = await importLetterboxdBatch({ expectedDid: job.did, items });
				if (!active()) return;
				if (!result) throw new Error('No answer');
			} catch (cause) {
				pending = job;
				step = { name: 'pick' };
				problem = {
					message: failure(cause, 'The import stopped. Your progress is saved.'),
					retry: () => run(job)
				};
				return;
			}

			if (!result.ok) {
				step = { ...progress, waitUntil: Date.now() + result.retryAfter * 1000 };
				await sleep(result.retryAfter * 1000);
				continue;
			}

			job.written += result.written;
			job.updated = (job.updated ?? 0) + result.updated;
			job.failed += result.failed;
			job.skipped = (job.skipped ?? 0) + (result.skipped ?? 0);
			if (result.leftOut?.length) (job.leftOut ??= []).push(...result.leftOut);
			job.done += batch.length;
		}

		if (!ownsCheckpoint()) return changedJob();
		localStorage.removeItem(JOB_KEY);
		step = {
			name: 'finished',
			totals: {
				written: job.written,
				updated: job.updated,
				failed: job.failed,
				skipped: job.skipped,
				leftOut: job.leftOut,
				lists: job.lists
			}
		};
	}

	async function start(current: ImportPlan) {
		if (!expectedDid || !active() || step.name !== 'review') return;
		step = { name: 'importing', done: 0, total: current.items.length, current: '' };
		try {
			for (let index = 0; index < current.known.length; index += REMEMBER_BATCH_SIZE) {
				if (!active()) return;
				await rememberImported({
					expectedDid,
					keys: current.known.slice(index, index + REMEMBER_BATCH_SIZE)
				});
			}
		} catch (cause) {
			step = { name: 'pick' };
			problem = { message: failure(cause, 'Could not save your import history. Try again.') };
			return;
		}
		void run(
			{
				id: crypto.randomUUID(),
				did: expectedDid,
				items: current.items,
				done: 0,
				written: 0,
				failed: 0,
				lists: current.lists.length
			},
			true
		);
	}

	function discard() {
		const saved = readJson<Job>(JOB_KEY);
		if (saved && (saved.id !== pending?.id || saved.done !== pending.done)) return changedJob();
		if (saved) localStorage.removeItem(JOB_KEY);
		pending = null;
		problem = null;
	}

	function cancel() {
		loaded = null;
		picked = {};
		fixing = null;
		step = { name: 'pick' };
	}

	function retryFile() {
		if (problem?.retry) problem.retry();
		else if (lastFile) void open(lastFile);
	}

	function number(count: number) {
		return count.toLocaleString('en-US');
	}

	function plural(count: number, one: string, many = `${one}s`) {
		return `${number(count)} ${count === 1 ? one : many}`;
	}

	function filmName(film: LetterboxdFilm) {
		return film.year ? `${film.name} (${film.year})` : film.name;
	}

	function beforeUnload(event: BeforeUnloadEvent) {
		if (step.name === 'importing' || step.name === 'matching') event.preventDefault();
	}

	function drop(event: DragEvent) {
		event.preventDefault();
		dragging = false;
		void open(event.dataTransfer?.files[0]);
	}
</script>

<svelte:window onbeforeunload={beforeUnload} />

<svelte:head>
	<title>Import from Letterboxd | atmo.watch</title>
	<meta name="robots" content="noindex, nofollow" />
</svelte:head>

{#snippet bar(done: number, total: number)}
	<div
		class="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-base-800"
		role="progressbar"
		aria-valuemin={0}
		aria-valuemax={total}
		aria-valuenow={done}
	>
		<div
			class="h-full rounded-full bg-accent-500 transition-[width] duration-300"
			style:width={`${total ? (done / total) * 100 : 0}%`}
		></div>
	</div>
{/snippet}

<main class="min-h-dvh bg-base-950 pb-12 text-base-50">
	<Container class="px-4 pt-8 pb-16 sm:pt-12">
		<h1 class="text-2xl font-semibold tracking-tight">Import from Letterboxd</h1>

		{#if !data.did}
			<p class="mt-4 text-base-300">Log in with your Atmosphere account to import your films.</p>
			<Button class="mt-6" onclick={() => loginDialog.show()}>Log in</Button>
		{:else if step.name === 'pick'}
			{#if pending}
				<div class="mt-6">
					<p class="text-base-300">
						An import stopped at {number(pending.done)} of {number(pending.items.length)}.
					</p>
					{@render bar(pending.done, pending.items.length)}
					<div class="mt-4 flex gap-3">
						<Button onclick={() => pending && run(pending)}>Continue</Button>
						<Button variant="ghost" onclick={discard}>Discard</Button>
					</div>
				</div>
				{#if problem}
					<p class="mt-4 text-sm text-red-300" role="alert">{problem.message}</p>
				{/if}
			{:else}
				<p class="mt-3 text-base-300">
					Export your data on
					<a
						href="https://letterboxd.com/settings/data/"
						target="_blank"
						rel="noopener noreferrer"
						class="text-accent-300 underline-offset-2 hover:underline">Letterboxd</a
					>
					(Settings → Data), then add the .zip here. Nothing is saved until you confirm.
				</p>
				<label
					class={cn(
						'mt-6 flex cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed px-6 py-14 text-center transition-colors focus-within:border-accent-400 sm:py-20',
						dragging
							? 'border-accent-400 bg-accent-500/5'
							: 'border-base-700 hover:border-base-500 hover:bg-base-900/50'
					)}
					ondragenter={(event) => {
						event.preventDefault();
						dragging = true;
					}}
					ondragover={(event) => event.preventDefault()}
					ondragleave={(event) => {
						if (!event.currentTarget.contains(event.relatedTarget as Node)) dragging = false;
					}}
					ondrop={drop}
				>
					<Icon img={FileArchive} class="size-8 text-base-400" />
					<span class="font-medium text-base-100">Drop your Letterboxd .zip here</span>
					<span class="text-sm text-base-400">or click to choose it</span>
					<input
						type="file"
						accept=".zip,application/zip"
						class="sr-only"
						onchange={(event) => {
							const file = event.currentTarget.files?.[0];
							event.currentTarget.value = '';
							void open(file);
						}}
					/>
				</label>
				{#if problem}
					<div class="mt-4 flex flex-wrap items-center gap-3" role="alert">
						<p class="text-sm text-red-300">{problem.message}</p>
						{#if problem.retry || lastFile}
							<Button size="sm" variant="secondary" onclick={retryFile}>Retry</Button>
						{/if}
					</div>
				{/if}
			{/if}
		{:else if step.name === 'reading'}
			<p class="mt-6 flex items-center gap-2 text-base-300" aria-live="polite">
				<Icon img={LoaderCircle} class="size-4 motion-safe:animate-spin" />
				Reading your export…
			</p>
		{:else if step.name === 'matching'}
			<p class="mt-6 text-base-300" aria-live="polite">
				Finding your films… {number(step.done)} of {number(step.total)}
			</p>
			{@render bar(step.done, step.total)}
			<p class="mt-3 text-sm text-base-400">Big exports take a few minutes.</p>
		{:else if step.name === 'review' && plan}
			{@const { counts, previews, favorites, lists, items, unresolvedFavorites } = plan}
			{@const rows = [
				{
					label: plural(counts.diary, 'diary entry', 'diary entries'),
					note: counts.reviews ? `${plural(counts.reviews, 'review')} with text` : '',
					films: previews.diary,
					count: counts.diary
				},
				{
					label: plural(counts.ratings, 'rating'),
					note: 'without a diary entry',
					films: previews.ratings,
					count: counts.ratings
				},
				{
					label: plural(counts.watched, 'watched film'),
					note: '',
					films: previews.watched,
					count: counts.watched
				},
				{
					label: plural(counts.watchlist, 'film'),
					note: 'on your watchlist',
					films: previews.watchlist,
					count: counts.watchlist
				},
				{
					label: plural(counts.liked, 'liked film'),
					note: '',
					films: previews.liked,
					count: counts.liked
				},
				{
					label: plural(favorites.added, 'favourite'),
					note: '',
					films: previews.favorites,
					count: favorites.added
				}
			].filter((row) => row.count > 0)}

			{#if items.length === 0}
				<p class="mt-6 text-base-300">Nothing new to import.</p>
			{:else if rows.length > 0 || lists.length > 0}
				<ul class="mt-6 divide-y divide-base-800 border-y border-base-800">
					{#each rows as row (row.label)}
						<li class="flex items-center justify-between gap-4 py-3">
							<p class="min-w-0">
								<span class="font-medium text-base-100">{row.label}</span>
								{#if row.note}<span class="text-sm text-base-400"> {row.note}</span>{/if}
							</p>
							<PosterStrip
								films={row.films}
								class="max-w-[45%] shrink-0 justify-end overflow-hidden"
							/>
						</li>
					{/each}
					{#each lists as list (list.name)}
						<li class="flex items-center justify-between gap-4 py-3">
							<p class="min-w-0">
								<span class="font-medium break-words text-base-100">{list.name}</span>
								<span class="text-sm text-base-400">
									{list.existing
										? `+${plural(list.added, 'film')} to your list`
										: `list, ${plural(list.added, 'film')}`}
								</span>
								{#if list.capped}
									<span class="block text-sm text-base-400">
										Only the first {number(MAX_LIST_ITEMS)} films; {number(list.capped)} left out.
									</span>
								{/if}
							</p>
							<PosterStrip
								films={list.films}
								class="max-w-[45%] shrink-0 justify-end overflow-hidden"
							/>
						</li>
					{/each}
				</ul>
			{/if}

			{#if counts.existing || counts.removed || counts.corrected || counts.updated || counts.changed || favorites.skipped || unresolvedFavorites.length}
				<ul class="mt-3 space-y-1 text-sm text-base-400">
					{#if counts.corrected}
						<li>
							{plural(counts.corrected, 'earlier match', 'earlier matches')} corrected.
						</li>
					{/if}
					{#if counts.updated}
						<li>
							{plural(counts.updated, 'rating')} updated to your current Letterboxd rating.
						</li>
					{/if}
					{#if counts.changed}
						<li>
							{plural(counts.changed, 'edited or unverified entry', 'edited or unverified entries')} left
							unchanged.
							<details>
								<summary>Review skipped titles</summary><span>{plan.leftOut.join(', ')}</span>
							</details>
						</li>
					{/if}
					{#if counts.existing}
						<li>{plural(counts.existing, 'entry', 'entries')} already here, skipped.</li>
					{/if}
					{#if counts.removed}
						<li>
							{plural(counts.removed, 'film')} you removed after the last import stay removed.
						</li>
					{/if}
					{#if favorites.skipped}
						<li>You already have favourites here, so your Letterboxd ones are skipped.</li>
					{/if}
					{#if unresolvedFavorites.length}
						<li>
							{plural(unresolvedFavorites.length, 'favourite')} not in the export, skipped.
						</li>
					{/if}
				</ul>
			{/if}

			{#if toCheck.length > 0}
				<section class="mt-8" aria-labelledby="check-heading">
					<h2 id="check-heading" class="font-medium text-base-100">
						{plural(toCheck.length, 'film')} to check
					</h2>
					<p class="mt-1 text-sm text-base-400">
						Not found or matched by a guess. Pick the right film or skip it.
					</p>
					<ul class="mt-3 divide-y divide-base-800 border-y border-base-800">
						{#each toCheck as row (row.key)}
							<li class="py-2.5">
								<div class="flex items-center gap-3">
									<div class="aspect-2/3 w-8 shrink-0 overflow-hidden rounded-sm bg-base-800">
										{#if row.match?.posterUrl && row.state !== 'skipped'}
											<img
												src={row.match.posterUrl.replace('/t/p/w500/', '/t/p/w92/')}
												alt=""
												class="size-full object-cover"
											/>
										{/if}
									</div>
									<div class="min-w-0 flex-1 text-sm">
										<p class="truncate text-base-100">{filmName(row.film)}</p>
										<p
											class={cn(
												'truncate',
												row.state === 'missing' ? 'text-amber-300/90' : 'text-base-400'
											)}
										>
											{#if row.state === 'missing'}
												Not found
											{:else if row.state === 'skipped'}
												Skipped
											{:else}
												→ {row.match?.title}{row.match?.year ? ` (${row.match.year})` : ''}
											{/if}
										</p>
									</div>
									<div class="flex shrink-0 gap-1">
										{#if row.state === 'picked' || row.state === 'skipped'}
											<Button size="sm" variant="ghost" onclick={() => undo(row.key)}>Undo</Button>
										{:else}
											<Button
												size="sm"
												variant="ghost"
												aria-expanded={fixing === row.key}
												onclick={() => (fixing = fixing === row.key ? null : row.key)}
											>
												{row.state === 'missing' ? 'Find' : 'Change'}
											</Button>
											<Button size="sm" variant="ghost" onclick={() => skipFilm(row.key)}>
												Skip
											</Button>
										{/if}
									</div>
								</div>
								{#if fixing === row.key}
									<SearchCommand
										did={data.did}
										inline
										autofocus
										initialQuery={row.film.name}
										mediaTypes={['movie', 'tv_show']}
										placeholder="Search a film or show…"
										class="mt-3"
										onSelect={(item) => pickMatch(row.key, item)}
									/>
								{/if}
							</li>
						{/each}
					</ul>
				</section>
			{/if}

			<div class="mt-8 flex flex-wrap gap-3">
				{#if items.length > 0}
					<Button onclick={() => start(plan)}>
						Import {plural(items.filter((item) => item.kind !== 'list').length, 'entry', 'entries')}
					</Button>
				{/if}
				<Button variant="ghost" onclick={cancel}>Cancel</Button>
			</div>
		{:else if step.name === 'importing'}
			<p class="mt-6 text-base-300" aria-live="polite">
				Importing… {number(step.done)} of {number(step.total)}
				{#if step.current}<span class="text-base-400">· {step.current}</span>{/if}
			</p>
			{@render bar(step.done, step.total)}
			{#if step.waitUntil && step.waitUntil > now}
				<p class="mt-3 text-sm text-base-400">
					Your server asked to slow down. Continuing in {Math.ceil((step.waitUntil - now) / 1000)}s.
				</p>
			{/if}
			<p class="mt-3 text-sm text-base-400">You can leave and continue later.</p>
		{:else if step.name === 'finished'}
			<p class="mt-6 text-base-200">
				Done. {plural(step.totals.written, 'entry', 'entries')} imported{step.totals.updated
					? `, ${plural(step.totals.updated, 'rating')} updated`
					: ''}.
			</p>
			{#if step.totals.skipped}
				<p class="mt-2 text-sm text-base-400">
					{plural(step.totals.skipped, 'entry', 'entries')} skipped during import.
				</p>
				{#if step.totals.leftOut?.length}
					<p class="mt-2 text-sm text-base-400">
						Check your library for duplicate or unconfirmed entries: {step.totals.leftOut.join(
							', '
						)}.
					</p>
				{/if}
			{/if}
			{#if step.totals.failed}
				<p class="mt-2 text-sm text-base-400">
					{plural(step.totals.failed, 'film')} could not be loaded and {step.totals.failed === 1
						? 'was'
						: 'were'} skipped. Importing again picks them up.
				</p>
			{/if}
			<div class="mt-6 flex flex-wrap gap-3">
				<Button href={resolve('/profile/[actor]', { actor: data.did })}>Your profile</Button>
				<Button variant="secondary" href={resolve('/profile/[actor]/diary', { actor: data.did })}>
					Diary
				</Button>
				{#if step.totals.lists}
					<Button
						variant="secondary"
						href={`${resolve('/profile/[actor]', { actor: data.did })}?tab=lists`}
					>
						Lists
					</Button>
				{/if}
			</div>
		{/if}
	</Container>
</main>
