<script lang="ts">
	import { FAVORITE_SLOTS, mediaKey, type MediaSummary, posterUrl } from '@atmo-dev/kit/watch-data';
	import { invalidateAll } from '$app/navigation';
	import { Button, Icon } from '@atmo-dev/kit';
	import { ChevronLeft, ChevronRight, X } from '@sketchyicons/svelte';
	import { loadFavoriteDraft, saveFavorites } from '$lib/list-write.remote';
	import { cn, errorMessage } from '$lib/utils';
	import { PosterCard } from '@atmo-dev/kit/watch';
	import { links } from '$lib/watch-cards';
	import PosterActions from './PosterActions.svelte';
	import SearchCommand from './SearchCommand.svelte';

	let {
		favorites,
		editable = false,
		did = null
	}: { favorites: MediaSummary[]; editable?: boolean; did?: string | null } = $props();

	let editing = $state(false);
	let slots = $state<Array<MediaSummary | null>>([]);
	let selected = $state(0);
	let saving = $state(false);
	let saveError = $state('');

	let expected = $state<Awaited<ReturnType<typeof loadFavoriteDraft>>['expected']>();
	let loading = $state(false);
	async function edit() {
		if (loading) return;
		const owner = did;
		expected = undefined;
		saveError = '';
		loading = true;
		try {
			const draft = await loadFavoriteDraft();
			if (!editable || owner !== did) return;
			expected = draft.expected;
			slots = Array.from({ length: FAVORITE_SLOTS }, (_, i) => {
				const item = draft.items[i];
				if (!item) return null;
				const card = favorites.find((other) => mediaKey(other) === mediaKey(item));
				return {
					...item,
					title: item.title || card?.title || `#${item.tmdbId}`,
					poster: item.poster ?? card?.poster ?? null
				};
			});
			selected = Math.max(0, slots.indexOf(null));
			editing = true;
		} catch (cause) {
			saveError = errorMessage(cause, 'Could not load favorites.');
		} finally {
			loading = false;
		}
	}

	function pick(item: MediaSummary) {
		const existing = slots.findIndex((slot) => slot && mediaKey(slot) === mediaKey(item));
		if (existing !== -1) slots[existing] = slots[selected];
		slots[selected] = item;
		const nextEmpty = slots.indexOf(null);
		if (nextEmpty !== -1) selected = nextEmpty;
	}

	function move(index: number, offset: number) {
		const target = index + offset;
		if (target < 0 || target >= FAVORITE_SLOTS) return;
		[slots[index], slots[target]] = [slots[target], slots[index]];
		selected = target;
	}

	function tmdbPosterUrl(item: MediaSummary) {
		const url = posterUrl(item.poster, 'w500');
		return url?.startsWith('https://image.tmdb.org/t/p/') ? url : undefined;
	}

	async function save() {
		if (!did || !expected || saving) return;
		saving = true;
		saveError = '';
		try {
			await saveFavorites({
				expectedDid: did,
				expected,
				items: slots.flatMap((item) => {
					if (!item) return [];
					const url = tmdbPosterUrl(item);
					return [
						{
							creativeWorkType: item.creativeWorkType,
							tmdbId: item.tmdbId,
							title: item.title,
							...(url ? { posterUrl: url } : {})
						}
					];
				})
			});
			await invalidateAll();
			editing = false;
		} catch (cause) {
			expected = undefined;
			saveError = errorMessage(cause, 'Could not confirm your favorites. Reload to check them.');
		} finally {
			saving = false;
		}
	}
</script>

{#if editable && !editing && (loading || saveError)}
	<p class="mt-3 text-sm" role="status">{loading ? 'Loading favorites…' : saveError}</p>
{/if}
<!-- editable ends with the session: signing out closes the editor. -->
{#if editing && editable}
	<section class="mt-6" aria-label="Edit favorite films">
		<div class="grid grid-cols-4 gap-3 sm:gap-4">
			{#each slots as slot, index (index)}
				<div class="flex flex-col gap-1.5">
					<button
						type="button"
						onclick={() => (selected = index)}
						aria-label={slot ? `Replace ${slot.title}` : `Choose film ${index + 1}`}
						aria-pressed={selected === index}
						class={cn(
							'aspect-2/3 w-full overflow-hidden rounded-md border bg-base-900/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400',
							selected === index ? 'border-accent-400' : 'border-dashed border-base-800'
						)}
					>
						{#if slot?.poster}
							<img src={posterUrl(slot.poster, 'w342')} alt="" class="size-full object-cover" />
						{:else if slot}
							<span class="p-2 text-xs text-base-300">{slot.title}</span>
						{/if}
					</button>
					{#if slot}
						<div class="flex justify-center text-base-400">
							<button
								type="button"
								onclick={() => move(index, -1)}
								disabled={index === 0}
								aria-label={`Move ${slot.title} left`}
								class="rounded p-1 hover:text-white disabled:opacity-30"
							>
								<Icon img={ChevronLeft} class="size-4" />
							</button>
							<button
								type="button"
								onclick={() => (slots[index] = null)}
								aria-label={`Remove ${slot.title}`}
								class="rounded p-1 hover:text-white"
							>
								<Icon img={X} class="size-4" />
							</button>
							<button
								type="button"
								onclick={() => move(index, 1)}
								disabled={index === FAVORITE_SLOTS - 1}
								aria-label={`Move ${slot.title} right`}
								class="rounded p-1 hover:text-white disabled:opacity-30"
							>
								<Icon img={ChevronRight} class="size-4" />
							</button>
						</div>
					{/if}
				</div>
			{/each}
		</div>

		<SearchCommand
			{did}
			autofocus
			onSelect={pick}
			placeholder={`Search a film for slot ${selected + 1}…`}
			class="mt-4"
		/>

		{#if saveError}
			<p class="mt-3 text-sm text-red-300" role="alert">{saveError}</p>
		{/if}
		<div class="mt-4 flex gap-2">
			{#if expected}
				<Button size="sm" onclick={save} loading={saving} disabled={saving}>save</Button>
			{:else}
				<Button size="sm" onclick={edit} {loading} disabled={loading}>reload</Button>
			{/if}
			<Button
				size="sm"
				variant="ghost"
				onclick={() => (editing = false)}
				disabled={saving || loading}
			>
				cancel
			</Button>
		</div>
	</section>
{:else if favorites.length === 0 && editable}
	<button
		type="button"
		onclick={edit}
		class="mt-6 text-sm text-base-400 transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-accent-400"
	>
		+ Add favorite films
	</button>
{:else if favorites.length > 0}
	<section class="mt-6" aria-labelledby="favorites-heading">
		<div class="flex items-baseline justify-between">
			<h2
				id="favorites-heading"
				class="text-xs font-semibold tracking-wide text-base-400 uppercase"
			>
				Favorites
			</h2>
			{#if editable}
				<button
					type="button"
					onclick={edit}
					class="text-xs text-base-400 transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-accent-400"
				>
					edit
				</button>
			{/if}
		</div>
		<div class="mt-3 grid grid-cols-4 gap-3 sm:gap-4">
			{#each favorites as item (mediaKey(item))}
				<PosterCard {item} showTitle={false} {links}>
					{#snippet actions(card, item)}
						<PosterActions {item} overlayClass="aspect-2/3">{@render card()}</PosterActions>
					{/snippet}
				</PosterCard>
			{/each}
			{#if editable}
				{#each Array(FAVORITE_SLOTS - favorites.length).keys() as index (index)}
					<button
						type="button"
						onclick={edit}
						aria-label="Choose a favorite film"
						class="aspect-2/3 min-h-0 w-full rounded-md border border-dashed border-base-800 text-2xl text-base-600 transition-colors hover:border-base-600 hover:text-base-400 focus-visible:outline-2 focus-visible:outline-accent-400"
					>
						+
					</button>
				{/each}
			{/if}
		</div>
	</section>
{/if}
