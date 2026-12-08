<script lang="ts">
	import { resolve } from '$app/paths';
	import { Icon } from '@atmo-dev/kit';
	import { Clock, Ellipsis, Eye, Heart, type IconNode } from '@sketchyicons/svelte';
	import { posterUrl } from '$lib/images';
	import { posterSheet, posterStates, type PosterToggle } from '$lib/poster-state.svelte';
	import type { MediaSummary } from '$lib/types';
	import { slugify, toMediaRouteKind } from '$lib/utils';
	import PosterPlaceholder from './PosterPlaceholder.svelte';
	import Rating from './Rating.svelte';

	const LONG_PRESS_MS = 450;
	const MOVE_TOLERANCE = 10;

	let {
		item,
		showTitle = true,
		rating,
		nofollow = false,
		actions = true
	}: {
		item: MediaSummary;
		showTitle?: boolean;
		rating?: number;
		nofollow?: boolean;
		/** Quick actions for signed-in viewers: a bar on hover/focus, a sheet on long-press. */
		actions?: boolean;
	} = $props();
	let itemUrl = $derived(
		resolve('/[kind]/[id]', {
			kind: toMediaRouteKind(item.creativeWorkType),
			id: `${item.tmdbId}-${slugify(item.title)}`
		})
	);

	let card = $state<HTMLElement | null>(null);
	let enabled = $derived(actions && Boolean(posterStates.did));
	let viewerState = $derived(enabled ? posterStates.get(item) : undefined);
	let message = $derived(enabled ? posterStates.message(item) : '');
	let pressing = $state(false);
	let pressTimer: ReturnType<typeof setTimeout> | undefined;
	let pressStart: { x: number; y: number } | undefined;
	let suppressClick = false;

	const toggles: Array<{
		key: PosterToggle;
		icon: IconNode;
		label: (on: boolean) => string;
		fill?: boolean;
	}> = [
		{ key: 'watched', icon: Eye, label: (on) => (on ? 'Mark as unwatched' : 'Mark as watched') },
		{ key: 'liked', icon: Heart, label: () => 'Like', fill: true },
		{ key: 'watchlisted', icon: Clock, label: () => 'Watchlist' }
	];

	// Load the viewer's state for posters scrolled into view, on devices that hover;
	// on touch, the long-press sheet loads it.
	$effect(() => {
		if (!enabled || !card || !matchMedia('(hover: hover)').matches) return;
		return posterStates.observe(card, item);
	});

	function cancelPress() {
		clearTimeout(pressTimer);
		pressTimer = undefined;
		pressStart = undefined;
		pressing = false;
	}

	function onpointerdown(event: PointerEvent) {
		if (!enabled || event.pointerType === 'mouse' || !event.isPrimary) return;
		suppressClick = false;
		pressStart = { x: event.clientX, y: event.clientY };
		pressing = true;
		pressTimer = setTimeout(() => {
			cancelPress();
			suppressClick = true;
			navigator.vibrate?.(10);
			posterSheet.show(item);
		}, LONG_PRESS_MS);
	}

	function onpointermove(event: PointerEvent) {
		if (!pressStart) return;
		if (Math.hypot(event.clientX - pressStart.x, event.clientY - pressStart.y) > MOVE_TOLERANCE) {
			cancelPress();
		}
	}

	// The tap that ends a long-press must not also open the film.
	function onclickcapture(event: MouseEvent) {
		if (!suppressClick) return;
		suppressClick = false;
		event.preventDefault();
		event.stopPropagation();
	}

	function oncontextmenu(event: Event) {
		if (enabled) event.preventDefault();
	}
</script>

<!-- The long-press is a shortcut for the "More" button and the film link inside. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	bind:this={card}
	class={`group relative transition-transform duration-150 ${enabled ? 'select-none [-webkit-touch-callout:none]' : ''} ${pressing ? 'scale-95' : ''}`}
	{onpointerdown}
	{onpointermove}
	onpointerup={cancelPress}
	onpointercancel={cancelPress}
	onpointerleave={cancelPress}
	{oncontextmenu}
	{onclickcapture}
>
	<div
		class="pointer-events-none relative z-20 aspect-2/3 h-auto min-h-44 w-full overflow-hidden rounded-md border border-base-800 bg-base-900/50 transition-opacity duration-75 group-hover:opacity-75"
	>
		{#if item.poster}
			<img
				src={posterUrl(item.poster, 'w342')}
				alt="Poster for {item.title}"
				class="size-full object-cover object-center"
				loading="lazy"
				draggable="false"
			/>
		{:else}
			<PosterPlaceholder title={item.title} year={item.year} />
		{/if}
		{#if rating !== undefined}
			<div class="absolute inset-0 bg-linear-to-b from-transparent via-black/10 to-black/70"></div>
			<div class="absolute right-0 bottom-2 left-0 flex justify-center">
				<Rating {rating} />
			</div>
		{/if}
	</div>

	{#if showTitle}
		<h3 class="mt-2 text-sm font-medium text-base-50 sm:text-base">
			<a href={itemUrl} rel={nofollow ? 'nofollow' : undefined} data-sveltekit-preload-data="hover">
				<span aria-hidden="true" class="absolute inset-0"></span>
				<span class="line-clamp-2">{item.title}</span>
			</a>
		</h3>
	{:else}
		<a
			href={itemUrl}
			rel={nofollow ? 'nofollow' : undefined}
			aria-label={item.title}
			class="absolute inset-0 z-30"
			data-sveltekit-preload-data="hover"
		></a>
	{/if}

	{#if enabled}
		<!-- Sits on the poster's bottom edge; only devices that hover (or keyboard focus) show it. -->
		<div
			class="pointer-events-none absolute inset-x-0 top-0 z-40 hidden aspect-2/3 min-h-44 flex-col justify-end [@media(hover:hover)]:flex"
		>
			{#if message}
				<p
					class="pointer-events-auto mx-1 mb-1 rounded-md bg-black/85 px-2 py-1.5 text-center text-[11px] leading-4 text-base-100"
					role="status"
				>
					{message}
				</p>
			{/if}
			<div
				role="group"
				aria-label={`Quick actions for ${item.title}`}
				class="pointer-events-auto flex translate-y-1 items-center justify-around rounded-b-md bg-black/80 px-0.5 py-0.5 opacity-0 backdrop-blur-sm transition duration-150 group-focus-within:translate-y-0 group-focus-within:opacity-100 group-hover:translate-y-0 group-hover:opacity-100 motion-reduce:transition-none"
				aria-busy={!viewerState}
			>
				{#each toggles as toggle (toggle.key)}
					{@const on = viewerState?.[toggle.key] ?? false}
					<button
						type="button"
						onclick={() => void posterStates.toggle(item, toggle.key)}
						disabled={!viewerState}
						aria-pressed={on}
						aria-label={toggle.label(on)}
						aria-busy={posterStates.pending(item, toggle.key)}
						class={`flex size-8 items-center justify-center rounded transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white/70 disabled:opacity-40 ${on ? 'text-accent-400' : 'text-base-300 hover:text-white'}`}
					>
						<Icon
							img={toggle.icon}
							class={`size-4.5 ${on && toggle.fill ? '[&_path]:fill-current' : ''}`}
							strokeWidth={on ? 2.2 : 1.7}
							aria-hidden="true"
						/>
					</button>
				{/each}
				<button
					type="button"
					onclick={() => posterSheet.show(item)}
					aria-label="More"
					aria-haspopup="dialog"
					class="flex size-8 items-center justify-center rounded text-base-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white/70"
				>
					<Icon img={Ellipsis} class="size-4.5" strokeWidth={1.7} aria-hidden="true" />
				</button>
			</div>
		</div>
	{/if}
</div>
