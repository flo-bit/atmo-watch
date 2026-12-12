<script lang="ts">
	import type { Snippet } from 'svelte';
	import { horizontalWheel } from '$lib/horizontal-wheel';
	import { cn } from '$lib/utils';

	let {
		children,
		class: className,
		label
	}: {
		children: Snippet;
		class?: string;
		label?: string;
	} = $props();
</script>

<!-- overflow-x-auto alone would let the row scroll vertically by whatever sticks out below,
such as a poster's hidden quick actions; the page should get those wheel gestures. -->
<div
	class={cn(
		'flex snap-x snap-mandatory [scrollbar-width:none] overflow-x-auto overflow-y-hidden overscroll-x-contain [&::-webkit-scrollbar]:hidden',
		className
	)}
	aria-label={label}
	data-sveltekit-preload-data="off"
	{@attach horizontalWheel}
>
	{@render children()}
</div>
