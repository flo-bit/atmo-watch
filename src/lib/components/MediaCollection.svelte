<script lang="ts">
	import type { MediaSummary } from '@atmo-dev/kit/watch-data';
	import HorizontalScroller from './HorizontalScroller.svelte';
	import { PosterCard, PosterGrid } from '@atmo-dev/kit/watch';
	import { links } from '$lib/watch-cards';
	import PosterActions from './PosterActions.svelte';
	import { Button, Icon, cn } from '@atmo-dev/kit';
	import { rowImages } from '$lib/row-images';
	import { ChevronDown } from '@sketchyicons/svelte';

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

	{#if !expanded && items.length > 5}
		<Button
			variant="secondary"
			size="sm"
			type="button"
			onclick={() => (expanded = true)}
			class={cn(
				'mt-5 hidden h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 lg:inline-flex dark:border-white/15 dark:bg-white/[0.07] dark:text-white dark:hover:bg-white/[0.12] dark:focus-visible:outline-white/70'
			)}
		>
			show more
			<Icon img={ChevronDown} class="size-3.5" />
		</Button>
	{/if}
</section>
