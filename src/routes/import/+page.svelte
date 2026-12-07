<script lang="ts">
	import { onMount } from 'svelte';
	import { Button } from '@atmo-dev/kit';
	import Container from '$lib/components/Container.svelte';
	import { loginDialog } from '$lib/login.svelte';
	import { filmKey, LetterboxdExportError, readLetterboxdExport } from '$lib/letterboxd/export';
	import {
		importLetterboxdBatch,
		loadImportState,
		matchLetterboxdFilms
	} from '$lib/letterboxd/import.remote';
	import {
		exportFilms,
		IMPORT_BATCH_SIZE,
		MATCH_BATCH_SIZE,
		planImport,
		type FilmMatch,
		type ImportItem,
		type ImportPlan
	} from '$lib/letterboxd/plan';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	type Job = { did: string; items: ImportItem[]; done: number; written: number; failed: number };
	type Step =
		| { name: 'pick' }
		| { name: 'matching'; done: number; total: number }
		| { name: 'review'; plan: ImportPlan }
		| { name: 'importing'; done: number; total: number; waitUntil?: number }
		| { name: 'finished'; written: number; failed: number };

	const JOB_KEY = 'atmo-watch:letterboxd-import';
	const MATCH_KEY = 'atmo-watch:letterboxd-matches';

	let step = $state<Step>({ name: 'pick' });
	let problem = $state('');
	let pending = $state<Job | null>(null);
	let now = $state(Date.now());
	let fileInput = $state<HTMLInputElement | null>(null);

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
		} catch {
			// Storage is full or blocked: the import still works, it just can't resume.
		}
	}

	onMount(() => {
		const job = readJson<Job>(JOB_KEY);
		if (job && job.did === data.did && job.done < job.items.length) pending = job;
		const timer = setInterval(() => (now = Date.now()), 1000);
		return () => clearInterval(timer);
	});

	async function pick(event: Event & { currentTarget: HTMLInputElement }) {
		const file = event.currentTarget.files?.[0];
		event.currentTarget.value = '';
		if (!file) return;
		problem = '';

		try {
			const parsed = await readLetterboxdExport(await file.arrayBuffer());
			const films = exportFilms(parsed);
			const cached = readJson<Record<string, FilmMatch | null>>(MATCH_KEY) ?? {};
			const matches: Record<string, FilmMatch | null> = {};
			const missing = films.filter((film) => {
				const key = filmKey(film);
				if (cached[key]) matches[key] = cached[key];
				return !cached[key];
			});

			step = { name: 'matching', done: films.length - missing.length, total: films.length };
			for (let index = 0; index < missing.length; index += MATCH_BATCH_SIZE) {
				const batch = missing.slice(index, index + MATCH_BATCH_SIZE);
				Object.assign(matches, await matchLetterboxdFilms(batch));
				step = { name: 'matching', done: step.done + batch.length, total: films.length };
				writeJson(MATCH_KEY, { ...cached, ...matches });
			}

			const existing = await loadImportState();
			step = { name: 'review', plan: planImport(parsed, matches, existing) };
		} catch (cause) {
			step = { name: 'pick' };
			problem =
				cause instanceof LetterboxdExportError
					? cause.message
					: 'Something went wrong. Try again in a moment.';
		}
	}

	const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

	async function run(job: Job) {
		pending = null;
		problem = '';
		writeJson(JOB_KEY, job);

		while (job.done < job.items.length) {
			step = { name: 'importing', done: job.done, total: job.items.length };
			const batch = job.items.slice(job.done, job.done + IMPORT_BATCH_SIZE);
			let result: Awaited<ReturnType<typeof importLetterboxdBatch>>;
			try {
				result = await importLetterboxdBatch(batch);
			} catch {
				problem = 'The import stopped. Your progress is saved.';
				pending = job;
				step = { name: 'pick' };
				return;
			}

			if (!result.ok) {
				const waitUntil = Date.now() + result.retryAfter * 1000;
				step = { name: 'importing', done: job.done, total: job.items.length, waitUntil };
				await sleep(result.retryAfter * 1000);
				continue;
			}

			job.written += result.written;
			job.failed += result.failed;
			job.done += batch.length;
			writeJson(JOB_KEY, job);
		}

		localStorage.removeItem(JOB_KEY);
		step = { name: 'finished', written: job.written, failed: job.failed };
	}

	function start(plan: ImportPlan) {
		if (!data.did) return;
		void run({ did: data.did, items: plan.items, done: 0, written: 0, failed: 0 });
	}

	function discard() {
		localStorage.removeItem(JOB_KEY);
		pending = null;
	}

	function plural(count: number, one: string, many = `${one}s`) {
		return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
	}

	function beforeUnload(event: BeforeUnloadEvent) {
		if (step.name === 'importing' || step.name === 'matching') event.preventDefault();
	}
</script>

<svelte:window onbeforeunload={beforeUnload} />

<svelte:head>
	<title>Import from Letterboxd | atmo.watch</title>
	<meta name="robots" content="noindex, nofollow" />
</svelte:head>

<main class="min-h-dvh bg-base-950 pb-12 text-base-50">
	<Container class="px-4 pt-8 pb-16 sm:pt-12">
		<h1 class="text-2xl font-semibold tracking-tight">Import from Letterboxd</h1>

		{#if !data.did}
			<p class="mt-4 text-base-300">Log in with your Atmosphere account to import your films.</p>
			<Button class="mt-6" onclick={() => loginDialog.show()}>Log in</Button>
		{:else if step.name === 'pick'}
			{#if pending}
				<div class="mt-6 flex flex-wrap items-center gap-3">
					<p class="w-full text-base-300">
						An import stopped at {pending.done.toLocaleString('en-US')} of
						{pending.items.length.toLocaleString('en-US')}.
					</p>
					<Button onclick={() => pending && run(pending)}>Continue</Button>
					<Button variant="ghost" onclick={discard}>Discard</Button>
				</div>
			{:else}
				<p class="mt-4 max-w-prose text-base-300">
					On Letterboxd, go to Settings → Data → Export your data, then pick the .zip file here.
					Nothing is saved until you confirm.
				</p>
				<input
					bind:this={fileInput}
					type="file"
					accept=".zip,application/zip"
					class="hidden"
					onchange={pick}
				/>
				<Button class="mt-6" onclick={() => fileInput?.click()}>Choose file</Button>
			{/if}
			{#if problem}
				<p class="mt-4 text-sm text-red-300" role="alert">{problem}</p>
			{/if}
		{:else if step.name === 'matching'}
			<p class="mt-6 text-base-300" aria-live="polite">
				Finding films… {step.done.toLocaleString('en-US')} / {step.total.toLocaleString('en-US')}
			</p>
			<progress class="progress mt-3" value={step.done} max={step.total}></progress>
		{:else if step.name === 'review'}
			{@const plan = step.plan}
			{@const { counts, unmatched, items, favorites, lists, unresolvedFavorites } = plan}
			{#if items.length === 0}
				<p class="mt-6 text-base-300">Everything in this export is already on atmo.watch.</p>
			{:else}
				<ul class="mt-6 space-y-1 text-base-200">
					{#if counts.diary}<li>{plural(counts.diary, 'diary entry', 'diary entries')}</li>{/if}
					{#if counts.reviews}<li>{plural(counts.reviews, 'review')} with text</li>{/if}
					{#if counts.ratings}<li>{plural(counts.ratings, 'rating')} without a diary entry</li>{/if}
					{#if counts.watched}<li>{plural(counts.watched, 'film')} marked as watched</li>{/if}
					{#if counts.watchlist}<li>{plural(counts.watchlist, 'watchlist film')}</li>{/if}
					{#if counts.liked}<li>{plural(counts.liked, 'liked film')}</li>{/if}
					{#if favorites.added}<li>{plural(favorites.added, 'favourite film')}</li>{/if}
					{#each lists as list (list.name)}
						<li>
							{list.name}: {list.existing
								? `${plural(list.added, 'film')} to add`
								: plural(list.added, 'film')}
						</li>
					{/each}
				</ul>
			{/if}
			{#if favorites.skipped}
				<p class="mt-3 text-sm text-base-400">
					You already have favourites here, so your Letterboxd favourites are skipped.
				</p>
			{/if}
			{#if unresolvedFavorites.length > 0}
				<p class="mt-3 text-sm text-base-400">
					{plural(unresolvedFavorites.length, 'favourite film')} not in the export, skipped:
					{#each unresolvedFavorites as uri, index (uri)}{index > 0 ? ', ' : ''}<a
							href={uri}
							class="underline hover:text-white"
							target="_blank"
							rel="noreferrer">{uri.replace('https://', '')}</a
						>{/each}
				</p>
			{/if}
			{#if counts.existing}
				<p class="mt-3 text-sm text-base-400">
					{plural(counts.existing, 'entry', 'entries')} already here will be skipped.
				</p>
			{/if}

			{#if unmatched.length > 0}
				<details class="mt-6 text-sm">
					<summary class="cursor-pointer text-base-300">
						{plural(unmatched.length, 'film')} not found, will be skipped
					</summary>
					<ul class="mt-2 space-y-0.5 text-base-400">
						{#each unmatched as film (filmKey(film))}
							<li>{film.name}{film.year ? ` (${film.year})` : ''}</li>
						{/each}
					</ul>
				</details>
			{/if}

			<div class="mt-8 flex gap-3">
				{#if items.length > 0}
					<Button onclick={() => start(plan)}>Import</Button>
				{/if}
				<Button variant="ghost" onclick={() => (step = { name: 'pick' })}>Cancel</Button>
			</div>
		{:else if step.name === 'importing'}
			<p class="mt-6 text-base-300" aria-live="polite">
				Importing… {step.done.toLocaleString('en-US')} / {step.total.toLocaleString('en-US')}
			</p>
			<progress class="progress mt-3" value={step.done} max={step.total}></progress>
			{#if step.waitUntil && step.waitUntil > now}
				<p class="mt-3 text-sm text-base-400">
					Your server asked us to slow down. Continuing in {Math.ceil(
						(step.waitUntil - now) / 1000
					)}s.
				</p>
			{/if}
			<p class="mt-3 text-sm text-base-400">You can leave and continue later.</p>
		{:else if step.name === 'finished'}
			<p class="mt-6 text-base-300">Done. {plural(step.written, 'entry', 'entries')} imported.</p>
			{#if step.failed}
				<p class="mt-2 text-sm text-base-400">
					{plural(step.failed, 'film')} could not be loaded and was skipped. Importing again will pick
					them up.
				</p>
			{/if}
			<Button class="mt-6" href={`/profile/${data.did}`}>Go to your profile</Button>
		{/if}
	</Container>
</main>

<style>
	.progress {
		appearance: none;
		display: block;
		height: 0.375rem;
		width: 100%;
		max-width: 28rem;
		overflow: hidden;
		border-radius: 9999px;
		background: var(--color-base-800);
	}
	.progress::-webkit-progress-bar {
		background: var(--color-base-800);
	}
	.progress::-webkit-progress-value {
		background: var(--color-accent-500);
		transition: width 0.3s;
	}
	.progress::-moz-progress-bar {
		background: var(--color-accent-500);
	}
</style>
