<script lang="ts">
	import { Icon } from '@atmo-dev/kit';
	import { LoaderCircle } from '@sketchyicons/svelte';
	import type { IconNode } from '@sketchyicons/svelte';
	import ActionTooltip from './ActionTooltip.svelte';

	let {
		icon,
		label,
		pressedLabel = label,
		ariaLabel,
		pressed = false,
		busy = false,
		fillIcon = false,
		onclick
	}: {
		icon: IconNode;
		/** Short label under the icon. */
		label: string;
		pressedLabel?: string;
		ariaLabel: string;
		pressed?: boolean;
		busy?: boolean;
		/** Fill the icon's shape when pressed (the heart). */
		fillIcon?: boolean;
		onclick: () => void;
	} = $props();
</script>

<button
	type="button"
	{onclick}
	aria-pressed={pressed}
	aria-label={ariaLabel}
	aria-busy={busy}
	class="group relative flex min-w-0 flex-col items-center gap-1.5 rounded-xl px-1 py-1 text-center text-white transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70 lg:p-0"
>
	<span
		class={`inline-flex size-10 items-center justify-center rounded-full border backdrop-blur-sm transition-colors lg:size-9 ${pressed ? 'border-accent-400 bg-accent-400 text-base-950 group-hover:bg-accent-300' : 'border-white/10 bg-white/10 text-white group-hover:bg-white/15'}`}
	>
		{#if busy}
			<Icon
				img={LoaderCircle}
				class="size-4 motion-safe:animate-spin"
				strokeWidth={1.8}
				aria-hidden="true"
			/>
		{:else}
			<Icon
				img={icon}
				class={`size-4 ${pressed && fillIcon ? '[&_path]:fill-current' : ''}`}
				strokeWidth={pressed ? 2.2 : 1.8}
				aria-hidden="true"
			/>
		{/if}
	</span>
	<span class="text-xs leading-4 font-medium text-base-200 lg:sr-only">
		{pressed ? pressedLabel : label}
	</span>
	<ActionTooltip label={pressed ? pressedLabel : label} />
</button>
