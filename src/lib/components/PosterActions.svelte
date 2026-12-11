<script lang="ts">
	import type { MediaSummary } from '@atmo-dev/kit/watch-data';
	import type { Snippet } from 'svelte';
	import { Icon } from '@atmo-dev/kit';
	import { Clock, Ellipsis, Eye, Heart, type IconNode } from '@sketchyicons/svelte';
	import { posterSheet, posterStates, type PosterToggle } from '$lib/poster-state.svelte';
	import { cn } from '$lib/utils';

	const LONG_PRESS_MS = 450;
	const MOVE_TOLERANCE = 10;

	let {
		item,
		variant = 'bar',
		overlayClass = 'aspect-2/3',
		class: className,
		children
	}: {
		item: MediaSummary;
		/** `bar`: the three toggles and "More"; `more`: only "More", for small posters. */
		variant?: 'bar' | 'more';
		/** Size of the poster inside, from the wrapper's top edge; the bar sits on its bottom. */
		overlayClass?: string;
		class?: string;
		children: Snippet;
	} = $props();

	let wrapper = $state<HTMLElement | null>(null);
	let enabled = $derived(Boolean(posterStates.did));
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

	// Posters scrolled into view ask for the viewer's state together, on devices
	// that hover; on touch, the long-press sheet loads it. "More" alone needs none.
	$effect(() => {
		if (!enabled || variant !== 'bar' || !wrapper || !matchMedia('(hover: hover)').matches) {
			return;
		}
		return posterStates.observe(wrapper, item);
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

	// The tap that ends a long-press must not also open the link underneath.
	function onclickcapture(event: MouseEvent) {
		if (!suppressClick) return;
		suppressClick = false;
		event.preventDefault();
		event.stopPropagation();
	}

	function oncontextmenu(event: Event) {
		if (enabled) event.preventDefault();
	}

	const buttonClass =
		'flex h-8 items-center justify-center rounded transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white/70';
</script>

<!-- The long-press is a shortcut for the "More" button inside. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	bind:this={wrapper}
	class={cn(
		'group/poster relative transition-transform duration-150',
		enabled && 'select-none [-webkit-touch-callout:none]',
		pressing && 'scale-95',
		className
	)}
	{onpointerdown}
	{onpointermove}
	onpointerup={cancelPress}
	onpointercancel={cancelPress}
	onpointerleave={cancelPress}
	{oncontextmenu}
	{onclickcapture}
>
	{@render children()}

	{#if enabled}
		<!-- On the poster's bottom edge; only devices that hover (or keyboard focus) show it. -->
		<div
			class={cn(
				'pointer-events-none absolute inset-x-0 top-0 z-40 hidden flex-col justify-end [@media(hover:hover)]:flex',
				overlayClass
			)}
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
				role={variant === 'bar' ? 'group' : undefined}
				aria-label={variant === 'bar' ? `Quick actions for ${item.title}` : undefined}
				class={cn(
					'pointer-events-auto flex translate-y-1 items-center opacity-0 transition duration-150 group-focus-within/poster:translate-y-0 group-focus-within/poster:opacity-100 group-hover/poster:translate-y-0 group-hover/poster:opacity-100 motion-reduce:transition-none',
					variant === 'bar' ? 'rounded-b-md bg-black/80 p-0.5 backdrop-blur-sm' : 'justify-end p-1'
				)}
				aria-busy={variant === 'bar' ? !viewerState : undefined}
			>
				{#if variant === 'bar'}
					{#each toggles as toggle (toggle.key)}
						{@const on = viewerState?.[toggle.key] ?? false}
						<button
							type="button"
							onclick={() => void posterStates.toggle(item, toggle.key)}
							disabled={!viewerState}
							aria-pressed={on}
							aria-label={toggle.label(on)}
							aria-busy={posterStates.pending(item, toggle.key)}
							class={cn(
								buttonClass,
								'min-w-0 flex-1 disabled:opacity-40',
								on ? 'text-accent-400' : 'text-base-300 hover:text-white'
							)}
						>
							<Icon
								img={toggle.icon}
								class={cn('size-4.5 shrink-0', on && toggle.fill && '[&_path]:fill-current')}
								strokeWidth={on ? 2.2 : 1.7}
								aria-hidden="true"
							/>
						</button>
					{/each}
				{/if}
				<button
					type="button"
					onclick={() => posterSheet.show(item)}
					aria-label={variant === 'bar' ? 'More' : `Quick actions for ${item.title}`}
					aria-haspopup="dialog"
					class={cn(
						buttonClass,
						'text-base-300 hover:text-white',
						variant === 'bar'
							? 'min-w-0 flex-1'
							: 'size-7 bg-black/80 backdrop-blur-sm hover:bg-black/90'
					)}
				>
					<Icon img={Ellipsis} class="size-4.5 shrink-0" strokeWidth={1.7} aria-hidden="true" />
				</button>
			</div>
		</div>
	{/if}
</div>
