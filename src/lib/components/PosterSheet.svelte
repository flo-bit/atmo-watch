<script lang="ts">
	import { posterUrl } from '@atmo-dev/kit/watch-data';
	import { Dialog } from 'bits-ui';
	import { untrack } from 'svelte';
	import { Icon } from '@atmo-dev/kit';
	import { Clock, Eye, Heart, Plus } from '@sketchyicons/svelte';
	import ActionToggle from './ActionToggle.svelte';
	import AddToListMenu from './AddToListMenu.svelte';
	import { createListDialog } from '$lib/list.svelte';
	import { loadMediaListState, type MediaListState } from '$lib/list-write.remote';
	import { posterSheet, posterStates } from '$lib/poster-state.svelte';
	import { reviewDialog } from '$lib/review.svelte';
	import { viewerError } from '$lib/viewer';

	let item = $derived(posterSheet.item);
	let viewerState = $derived(item ? posterStates.get(item) : undefined);
	let message = $derived(item ? posterStates.message(item) : '');
	let listState = $state<MediaListState | null>(null);
	let listLoading = $state(false);
	let listError = $state('');
	let request = 0;

	async function loadLists() {
		const current = item;
		if (!current) return;
		const id = ++request;
		listLoading = true;
		listError = '';
		try {
			const next = await loadMediaListState({
				creativeWorkType: current.creativeWorkType,
				tmdbId: current.tmdbId
			});
			if (id !== request) return;
			listState = next;
			posterStates.set(current, next);
		} catch (cause) {
			if (id !== request) return;
			listError = viewerError(cause, 'Could not load your lists.');
			// The toggles can still use the lighter batched lookup.
			posterStates.want(current);
		} finally {
			if (id === request) listLoading = false;
		}
	}

	$effect(() => {
		const current = posterSheet.open ? posterSheet.item : undefined;
		if (!current) return;
		untrack(() => {
			listState = null;
			// One request gives the toggles and the "add to list" menu their state.
			void loadLists();
		});
	});

	// "new list" opens its own dialog; this one steps aside.
	$effect(() => {
		if (createListDialog.open) posterSheet.hide();
	});

	function startLog() {
		const current = item;
		if (!current) return;
		posterSheet.hide();
		setTimeout(() => reviewDialog.show(current), 0);
	}
</script>

<Dialog.Root bind:open={posterSheet.open}>
	<Dialog.Portal>
		<Dialog.Overlay class="fixed inset-0 z-50 bg-black/55" />
		<Dialog.Content
			class="fixed inset-x-0 bottom-0 z-50 overflow-hidden rounded-t-2xl border-t border-white/10 bg-base-900 pb-[env(safe-area-inset-bottom)] text-white outline-none sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:w-80 sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:border"
		>
			{#if item}
				<div class="flex items-center gap-3 px-4 pt-4 pb-3">
					<div class="h-12 w-8 shrink-0 overflow-hidden rounded-sm bg-base-800">
						{#if item.poster}
							<img src={posterUrl(item.poster, 'w92')} alt="" class="size-full object-cover" />
						{/if}
					</div>
					<Dialog.Title class="line-clamp-2 min-w-0 text-sm font-semibold"
						>{item.title}</Dialog.Title
					>
				</div>

				<div
					class={`grid grid-cols-3 gap-1 px-1.5 transition-opacity ${viewerState ? '' : 'pointer-events-none opacity-40 motion-safe:animate-pulse'}`}
					aria-busy={!viewerState}
					inert={!viewerState}
				>
					<ActionToggle
						icon={Eye}
						label="watched"
						ariaLabel={viewerState?.watched ? 'Mark as unwatched' : 'Mark as watched'}
						pressed={viewerState?.watched ?? false}
						busy={posterStates.pending(item, 'watched')}
						onclick={() => item && void posterStates.toggle(item, 'watched')}
					/>
					<ActionToggle
						icon={Heart}
						label="like"
						pressedLabel="liked"
						ariaLabel="Like"
						fillIcon
						pressed={viewerState?.liked ?? false}
						busy={posterStates.pending(item, 'liked')}
						onclick={() => item && void posterStates.toggle(item, 'liked')}
					/>
					<ActionToggle
						icon={Clock}
						label="watchlist"
						ariaLabel="Watchlist"
						pressed={viewerState?.watchlisted ?? false}
						busy={posterStates.pending(item, 'watchlisted')}
						onclick={() => item && void posterStates.toggle(item, 'watchlisted')}
					/>
				</div>

				{#if message}
					<p class="px-4 pt-2 text-center text-xs text-base-300" role="status">{message}</p>
				{/if}

				<div class="px-3 pt-3 pb-3">
					<button
						type="button"
						onclick={startLog}
						class="inline-flex h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-base-50 px-4 text-sm font-semibold text-base-950 transition hover:bg-base-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80"
					>
						<Icon img={Plus} class="size-4" strokeWidth={2.2} />
						Log
					</button>
				</div>

				<div class="flex border-t border-white/10">
					<AddToListMenu
						{item}
						did={posterStates.did}
						variant="row"
						side="top"
						state={listState}
						loading={listLoading}
						stateError={listError}
						onStateChange={(next) => (listState = next)}
						onRefresh={loadLists}
					/>
				</div>
			{/if}
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
