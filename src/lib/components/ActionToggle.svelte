<script lang="ts">
	import { Icon } from '@atmo-dev/kit';
	import type { IconNode } from '@sketchyicons/svelte';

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
	class={`group flex min-h-16 min-w-0 flex-col items-center justify-center gap-1.5 rounded-xl transition-colors hover:bg-white/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white/70 ${pressed ? 'text-white' : 'text-base-400 hover:text-base-100'}`}
>
	<Icon
		img={icon}
		class={`size-6 transition-colors ${pressed ? 'text-accent-400' : ''} ${pressed && fillIcon ? '[&_path]:fill-current' : ''}`}
		strokeWidth={pressed ? 2.2 : 1.6}
		aria-hidden="true"
	/>
	<span class="text-xs leading-none font-medium">{pressed ? pressedLabel : label}</span>
</button>
