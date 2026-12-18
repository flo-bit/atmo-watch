<script lang="ts">
	import { Icon } from '@atmo-dev/kit';
	import { EyeOff } from '@sketchyicons/svelte';
	import { tick, type Snippet } from 'svelte';
	let {
		reply = false,
		hidden,
		reveal,
		children
	}: { reply?: boolean; hidden: boolean; reveal: () => void; children: Snippet } = $props();
	let content = $state<HTMLDivElement>();
	async function show() {
		reveal();
		await tick();
		content?.focus();
	}
	const id = $props.id();
</script>

<!-- Match Kit ReviewCard without mounting hidden links, alt text or media. -->
{#if hidden}
	<button
		type="button"
		onclick={show}
		aria-labelledby={`${id}-action`}
		aria-describedby={`${id}-warning`}
		class="flex min-h-20 w-full flex-col items-center justify-center gap-0.5 rounded-lg bg-base-900/60 px-4 text-xs hover:bg-base-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-300"
	>
		<Icon img={EyeOff} class="size-4 text-base-300" strokeWidth={1.5} aria-hidden="true" />
		<span id={`${id}-warning`} class="font-semibold text-white"
			>This {reply ? 'reply' : 'review'} may contain spoilers</span
		>
		<span id={`${id}-action`} class="text-base-400">{reply ? 'Show reply' : 'Show review'}</span>
	</button>
{:else}
	<div
		bind:this={content}
		tabindex="-1"
		role="group"
		aria-label={reply ? 'Reply' : 'Review'}
		class="rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-300"
	>
		{@render children()}
	</div>
{/if}
