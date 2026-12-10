<script lang="ts">
	import { resolve } from '$app/paths';
	import type { Pathname } from '$app/types';
	import { Button, cn } from '@atmo-dev/kit';
	import type { Snippet } from 'svelte';

	let {
		href,
		label,
		tooltip = label,
		active = false,
		onclick,
		variant = 'sidebar',
		class: className,
		children
	}: {
		href?: Pathname;
		label: string;
		tooltip?: string;
		active?: boolean;
		onclick?: () => void;
		variant?: 'sidebar' | 'bottom';
		class?: string;
		children: Snippet;
	} = $props();

	let styles = $derived(
		cn(
			'group relative flex transition-colors',
			variant === 'bottom'
				? 'h-10 w-full items-center justify-center rounded-xl'
				: 'h-10 w-full items-center gap-3 rounded-lg bg-base-950/60 p-2.5 text-sm font-semibold shadow-lg shadow-black/20 backdrop-blur-md md:size-10',
			active
				? 'dark:text-accent-300'
				: variant === 'sidebar'
					? 'dark:text-base-200 dark:hover:bg-base-950/80 dark:hover:text-white'
					: 'dark:text-base-300 dark:hover:bg-white/10 dark:hover:text-white',
			className
		)
	);
</script>

{#snippet content()}
	{@render children()}
	<span class={variant === 'bottom' ? 'sr-only' : 'md:sr-only'}>{label}</span>
	{#if variant === 'sidebar'}
		<span
			aria-hidden="true"
			class="pointer-events-none absolute left-14 hidden rounded-lg bg-accent-950/20 px-3 py-2 text-xs whitespace-nowrap text-white opacity-0 backdrop-blur-md transition-opacity group-hover:opacity-100 md:block"
		>
			{tooltip}
		</span>
	{/if}
{/snippet}

{#if href}
	<Button
		variant="ghost"
		href={resolve(href)}
		class={styles}
		aria-label={label}
		aria-current={active ? 'page' : undefined}
	>
		{@render content()}
	</Button>
{:else}
	<Button variant="ghost" {onclick} class={styles} aria-label={label}>
		{@render content()}
	</Button>
{/if}
