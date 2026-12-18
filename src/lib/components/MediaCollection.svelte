<script lang="ts">
	import type { MediaSummary } from '@atmo-dev/kit/watch-data';
	import HorizontalScroller from './HorizontalScroller.svelte';
	import { PosterCard, PosterGrid } from '@atmo-dev/kit/watch';
	import { links } from '$lib/watch-cards';
	import PosterActions from './PosterActions.svelte';
	import { cn } from '@atmo-dev/kit';
	import { rowImages } from '$lib/row-images';
	import SectionToggle from './SectionToggle.svelte';

	let {
		title,
		items,
		class: className
	}: {
		title: string;
		items: readonly MediaSummary[];
		class?: string;
	} = $props();

	const posters = rowImages();
	let expanded = $state(false);
	let desktopItems = $derived(expanded ? items : items.slice(0, 5));
</script>

<section class={cn('w-full', className)}>
	<h2 class="text-lg font-semibold tracking-tight text-white">{title}</h2>

	<HorizontalScroller class="mt-4 gap-3 pb-3 lg:hidden" label={title}>
		{#each items as item, index (`${item.creativeWorkType}:${item.tmdbId}`)}
			<div class="w-32 shrink-0 snap-start sm:w-36" {@attach posters.observe(index)}>
				<PosterCard
					item={posters.ready(index) ? item : { ...item, poster: null }}
					showTitle={false}
					{links}
				>
					{#snippet actions(card)}
						<PosterActions {item} overlayClass="aspect-2/3">{@render card()}</PosterActions>
					{/snippet}
				</PosterCard>
			</div>
		{/each}
	</HorizontalScroller>
	<div class="hidden lg:block">
		<PosterGrid items={desktopItems} {links}>
			{#snippet actions(card, item)}
				<PosterActions {item} overlayClass="aspect-2/3">{@render card()}</PosterActions>
			{/snippet}
		</PosterGrid>
	</div>

	{#if items.length > 5}
		<SectionToggle bind:expanded section={title} desktopOnly />
	{/if}
</section>
