<script lang="ts">
	import { tmdbProfileUrl } from '@atmo-dev/kit/watch-data';
	import Avatar from './Avatar.svelte';

	let { path, name }: { path: string | null; name: string } = $props();
	let failed = $state<string>();
	let src = $derived(tmdbProfileUrl(path, 'w185'));
</script>

{#if src && failed !== src}
	<picture class="block aspect-4/5 w-full overflow-hidden rounded-ui border border-base-800">
		<!-- 96–112 CSS pixels in the horizontal row, up to 154 in the grid. -->
		<source
			media="(min-width: 64rem) and (min-resolution: 1.5dppx)"
			srcset={tmdbProfileUrl(path, 'h632')}
		/>
		<img
			{src}
			alt={name}
			loading="lazy"
			decoding="async"
			class="size-full object-cover"
			onerror={() => (failed = src)}
		/>
	</picture>
{:else}
	<Avatar alt={name} shape="rounded" class="aspect-4/5 w-full" />
{/if}
