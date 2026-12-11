<script lang="ts">
	// Kit's poster card and grid as the pages use them: same-tab links and the poster actions.
	import type { MediaSummary } from '@atmo-dev/kit/watch-data';
	import { PosterCard, PosterGrid } from '@atmo-dev/kit/watch';
	import PosterActions from '$lib/components/PosterActions.svelte';
	import { links } from '$lib/watch-cards';

	let {
		item,
		items,
		showTitle,
		nofollow
	}: {
		/** One card. */
		item?: MediaSummary;
		/** A grid instead. */
		items?: MediaSummary[];
		showTitle?: boolean;
		nofollow?: boolean;
	} = $props();
</script>

{#if items}
	<PosterGrid {items} {nofollow} {links}>
		{#snippet actions(card, item)}
			<PosterActions {item} overlayClass="aspect-2/3">{@render card()}</PosterActions>
		{/snippet}
	</PosterGrid>
{:else if item}
	<PosterCard {item} {showTitle} {nofollow} {links}>
		{#snippet actions(card, item)}
			<PosterActions {item} overlayClass="aspect-2/3">{@render card()}</PosterActions>
		{/snippet}
	</PosterCard>
{/if}
