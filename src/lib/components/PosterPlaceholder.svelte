<script lang="ts">
	import { cn } from '$lib/utils';

	let {
		title,
		year = null,
		class: className
	}: { title: string; year?: string | null; class?: string } = $props();
</script>

<span
	class={cn(
		'flex size-full flex-col items-center justify-center gap-0.5 overflow-hidden bg-base-900 p-2 text-center text-xs text-base-300',
		className
	)}
>
	<span class="line-clamp-4 break-words">{title || 'Untitled'}</span>
	{#if year}
		<span class="text-base-500">{year}</span>
	{/if}
</span>
