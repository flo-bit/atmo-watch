<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { Button, Modal } from '@atmo-dev/kit';
	import { backdropUrl } from '$lib/images';
	import {
		loadCoverBackdrops,
		resetProfileCover,
		setProfileCover
	} from '$lib/profile-cover.remote';
	import type { MediaSummary } from '$lib/types';
	import { cn } from '$lib/utils';
	import SearchCommand from './SearchCommand.svelte';

	let {
		open = $bindable(false),
		did,
		canReset = false
	}: { open?: boolean; did: string | null; canReset?: boolean } = $props();

	let item = $state<MediaSummary | null>(null);
	let backdrops = $state<string[]>([]);
	let selected = $state('');
	let loading = $state(false);
	let saving = $state<'save' | 'reset' | null>(null);
	let message = $state('');

	$effect(() => {
		if (!open) return;
		item = null;
		backdrops = [];
		selected = '';
		message = '';
	});

	async function pick(next: MediaSummary) {
		item = next;
		backdrops = [];
		selected = '';
		message = '';
		loading = true;
		try {
			const paths = await loadCoverBackdrops({
				creativeWorkType: next.creativeWorkType,
				tmdbId: next.tmdbId
			});
			if (item !== next) return;
			backdrops = paths;
			selected = paths[0] ?? '';
		} catch (cause) {
			message = cause instanceof Error ? cause.message : 'Could not load backdrops.';
		} finally {
			loading = false;
		}
	}

	async function run(kind: 'save' | 'reset', write: () => Promise<unknown>) {
		saving = kind;
		message = '';
		try {
			await write();
			await invalidateAll();
			open = false;
		} catch (cause) {
			message = cause instanceof Error ? cause.message : 'Could not save your cover.';
		} finally {
			saving = null;
		}
	}

	function save() {
		if (!item || !selected) return;
		const { creativeWorkType, tmdbId } = item;
		void run('save', () => setProfileCover({ creativeWorkType, tmdbId, path: selected }));
	}
</script>

<Modal
	bind:open
	title="Cover"
	class="max-w-2xl p-5 sm:p-5 dark:bg-base-950 [&_h2]:text-sm [&>header]:mb-4"
>
	<SearchCommand {did} autofocus inline onSelect={pick} placeholder="Search a film or show…" />

	{#if item}
		<p class="mt-5 truncate text-sm font-semibold text-base-200">{item.title}</p>
		{#if loading}
			<p class="mt-3 text-sm text-base-400">Loading…</p>
		{:else if backdrops.length === 0 && !message}
			<p class="mt-3 text-sm text-base-400">No backdrops for this title.</p>
		{:else}
			<div
				role="radiogroup"
				aria-label="Backdrops"
				class="mt-3 grid max-h-[50dvh] grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3"
			>
				{#each backdrops as path (path)}
					<button
						type="button"
						role="radio"
						aria-checked={selected === path}
						aria-label="Backdrop"
						onclick={() => (selected = path)}
						class={cn(
							'aspect-video overflow-hidden rounded-md border-2 bg-base-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400',
							selected === path ? 'border-accent-400' : 'border-transparent hover:border-base-600'
						)}
					>
						<img
							src={backdropUrl({ source: 'tmdb', path }, 'w300')}
							alt=""
							loading="lazy"
							class="size-full object-cover"
						/>
					</button>
				{/each}
			</div>
		{/if}
	{/if}

	{#if message}
		<p class="mt-3 text-sm text-red-300" role="alert">{message}</p>
	{/if}

	<div class="mt-5 flex items-center gap-2">
		<Button
			size="sm"
			onclick={save}
			loading={saving === 'save'}
			disabled={!selected || saving !== null}
		>
			save
		</Button>
		{#if canReset}
			<Button
				size="sm"
				variant="ghost"
				onclick={() => run('reset', () => resetProfileCover())}
				loading={saving === 'reset'}
				disabled={saving !== null}
			>
				reset
			</Button>
		{/if}
	</div>
</Modal>
