<script lang="ts" module>
	// Browser-only hints, never page data. Reopening search or switching menu
	// variants shouldn't repeatedly run a title's (possibly signed-in) loader.
	let lastHint = '';
	let nextHintAt = 0;

	function canWarm() {
		const { connection } = navigator as Navigator & {
			connection?: { saveData?: boolean; effectiveType?: string };
		};
		return (
			document.visibilityState === 'visible' &&
			navigator.onLine &&
			!connection?.saveData &&
			(!connection?.effectiveType || connection.effectiveType === '4g')
		);
	}
</script>

<script lang="ts">
	import {
		mediaKey,
		type MediaSummary,
		posterUrl,
		slugify,
		toMediaRouteKind
	} from '@atmo-dev/kit/watch-data';
	import { goto, preloadCode, preloadData } from '$app/navigation';
	import { navigating } from '$app/state';
	import { resolve } from '$app/paths';
	import { Command } from 'bits-ui';
	import { Icon } from '@atmo-dev/kit';
	import { Search, LoaderCircle } from '@sketchyicons/svelte';
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';

	// `did` is still passed by existing pickers but no longer used.
	// eslint-disable-next-line svelte/no-unused-props
	let {
		autofocus = true,
		class: className,
		placeholder = 'Search movies and TV shows…',
		inline = false,
		dialog = false,
		initialQuery = '',
		mediaTypes,
		onSelect,
		onNavigate,
		end
	}: {
		/** Unused; still accepted from existing pickers. */
		did?: string | null;
		autofocus?: boolean;
		class?: string;
		placeholder?: string;
		/** Show results below the field in the page flow instead of as a floating dropdown. */
		inline?: boolean;
		/** Fill a dialog: no surface of its own, results scroll in the remaining height. */
		dialog?: boolean;
		/** Text the field starts with. */
		initialQuery?: string;
		/** Only offer these kinds of titles. */
		mediaTypes?: MediaSummary['creativeWorkType'][];
		/** Pick a title instead of opening its page. */
		onSelect?: (item: MediaSummary) => void;
		onNavigate?: () => void;
		/** Shown at the end of the field, after the loading spinner. */
		end?: Snippet;
	} = $props();

	// svelte-ignore state_referenced_locally
	let query = $state(initialQuery);
	let results = $state<MediaSummary[]>([]);
	let searching = $state(false);
	let hasSearched = $state(false);
	let searchError = $state('');
	let resultsOpen = $state(false);
	let rootElement = $state<HTMLElement | null>(null);
	let inputElement = $state<HTMLInputElement | null>(null);
	let resultsPlacement = $state<'above' | 'below'>('below');
	let resultsMaxHeight = $state(384);

	function details(item: MediaSummary) {
		const kind = item.creativeWorkType === 'tv_show' ? 'TV series' : 'Movie';
		return item.year ? `${item.year} · ${kind}` : kind;
	}

	// Scrolling results on a phone should reveal them, not leave half behind the keyboard.
	function dismissKeyboard() {
		if (document.activeElement === inputElement) inputElement?.blur();
	}

	function selectItem(item: MediaSummary) {
		if (!onSelect) {
			// Dismiss before the mobile keyboard resizes the viewport during navigation.
			resultsOpen = false;
			onNavigate?.();
			void goto(itemUrl(item));
			return;
		}

		onSelect(item);
		query = '';
	}

	function itemUrl(item: MediaSummary) {
		return resolve('/[kind]/[id]', {
			kind: toMediaRouteKind(item.creativeWorkType),
			id: `${item.tmdbId}-${slugify(item.title)}`
		});
	}

	let warmedCode = false;
	let hinted = false;

	// Trust search ranking even for partial titles. Only warm the first result
	// after a pause, never the rest of the list or a picker.
	function warmFirst(node: HTMLElement) {
		const first = results[0];
		if (onSelect || !first || !resultsOpen || !autofocus || !canWarm()) return;
		const url = itemUrl(first);
		const term = query.trim().toLowerCase();
		const canHint = term.length >= 4 && !hinted;
		if (warmedCode && !canHint) return;

		function hint() {
			if (
				!canWarm() ||
				navigating.to ||
				!node.isConnected ||
				!resultsOpen ||
				!autofocus ||
				query.trim().toLowerCase() !== term ||
				!node.closest('[aria-selected="true"]') ||
				location.pathname === url ||
				lastHint === url ||
				Date.now() < nextHintAt
			)
				return;
			hinted = true;
			lastHint = url;
			nextHintAt = Date.now() + 60_000;
			void preloadData(url).catch(() => {});
		}

		let timer: number | undefined;
		const observer = new IntersectionObserver(([entry]) => {
			window.clearTimeout(timer);
			if (!entry.isIntersecting || !canWarm() || !node.isConnected) return;
			if (!warmedCode) {
				warmedCode = true;
				void preloadCode(url).catch(() => {});
			}
			if (canHint) timer = window.setTimeout(hint, 350);
		});
		observer.observe(node);
		return () => {
			observer.disconnect();
			window.clearTimeout(timer);
		};
	}

	function handleFocusOut(event: FocusEvent) {
		if (dialog) return;
		const root = event.currentTarget as HTMLElement;
		const next = event.relatedTarget;

		if (!(next instanceof Node) || !root.contains(next)) {
			resultsOpen = false;
		}
	}

	function updateResultsPlacement() {
		if (!rootElement) return;

		const rect = rootElement.getBoundingClientRect();
		const viewport = window.visualViewport;
		const viewportTop = viewport?.offsetTop ?? 0;
		const viewportBottom = viewportTop + (viewport?.height ?? window.innerHeight);
		const gap = 8;
		const spaceAbove = Math.max(0, rect.top - viewportTop - gap);
		const spaceBelow = Math.max(0, viewportBottom - rect.bottom - gap);

		resultsPlacement = spaceAbove > spaceBelow && spaceBelow < 384 ? 'above' : 'below';
		const availableSpace = resultsPlacement === 'above' ? spaceAbove : spaceBelow;
		resultsMaxHeight = Math.max(64, Math.min(384, Math.floor(availableSpace)));
	}

	async function search(term: string, controller: AbortController) {
		try {
			const response = await fetch(`/api/search?q=${encodeURIComponent(term)}`, {
				signal: controller.signal
			});

			if (!response.ok) {
				throw new Error('Search is unavailable right now');
			}

			const items = (await response.json()) as MediaSummary[];
			if (controller.signal.aborted || term !== query.trim()) return;

			results = mediaTypes
				? items.filter((item) => mediaTypes.includes(item.creativeWorkType))
				: items;
			hasSearched = true;
		} catch (cause) {
			if (controller.signal.aborted) return;

			searchError = cause instanceof Error ? cause.message : 'Search is unavailable right now';
			hasSearched = true;
		} finally {
			if (!controller.signal.aborted && term === query.trim()) searching = false;
		}
	}

	$effect(() => {
		if (inline || dialog || !resultsOpen || query.trim().length < 2 || !rootElement) return;

		const frame = window.requestAnimationFrame(updateResultsPlacement);
		const viewport = window.visualViewport;
		window.addEventListener('resize', updateResultsPlacement);
		window.addEventListener('scroll', updateResultsPlacement, true);
		viewport?.addEventListener('resize', updateResultsPlacement);
		viewport?.addEventListener('scroll', updateResultsPlacement);

		return () => {
			window.cancelAnimationFrame(frame);
			window.removeEventListener('resize', updateResultsPlacement);
			window.removeEventListener('scroll', updateResultsPlacement, true);
			viewport?.removeEventListener('resize', updateResultsPlacement);
			viewport?.removeEventListener('scroll', updateResultsPlacement);
		};
	});

	$effect(() => {
		const term = query.trim();

		results = [];
		hasSearched = false;
		searchError = '';

		if (term.length < 2) {
			searching = false;
			return;
		}

		searching = true;
		const controller = new AbortController();
		const timeout = window.setTimeout(() => search(term, controller), 250);

		return () => {
			window.clearTimeout(timeout);
			controller.abort();
		};
	});
</script>

<Command.Root
	bind:ref={rootElement}
	shouldFilter={false}
	onfocusin={() => (resultsOpen = true)}
	onfocusout={handleFocusOut}
	loop={true}
	label="Search movies and TV shows"
	class={cn(
		dialog
			? 'flex min-h-0 flex-1 flex-col'
			: 'relative z-50 rounded-2xl border border-white/10 bg-black/40 shadow-2xl shadow-black/40 backdrop-blur-xl transition-colors focus-within:border-accent-500/50',
		className
	)}
>
	<div class={cn('flex shrink-0 items-center gap-3 px-4', dialog ? 'h-14' : 'h-16')}>
		<Icon img={Search} class="size-5 shrink-0 text-base-400" />

		<Command.Input
			bind:value={query}
			bind:ref={inputElement}
			{autofocus}
			data-autofocus={autofocus || undefined}
			autocomplete="off"
			spellcheck="false"
			{placeholder}
			class="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-lg font-medium text-white shadow-none ring-0 outline-none placeholder:text-base-500 focus:border-0 focus:ring-0 focus:outline-none"
		/>

		{#if searching}
			<Icon
				img={LoaderCircle}
				class="size-5 text-accent-400 motion-safe:animate-spin"
				label="Searching"
			/>
		{/if}
		{@render end?.()}
	</div>

	{#if resultsOpen && query.trim().length >= 2}
		<Command.List
			ontouchmove={dialog ? dismissKeyboard : undefined}
			class={cn(
				'overflow-y-auto p-2',
				dialog
					? 'min-h-0 flex-1 overscroll-contain border-t border-white/10'
					: inline
						? 'max-h-[min(24rem,50dvh)] border-t border-white/10'
						: 'absolute right-0 left-0 z-50 rounded-2xl border border-white/10 bg-base-950/95 shadow-2xl shadow-black/50 backdrop-blur-xl',
				!inline &&
					!dialog &&
					(resultsPlacement === 'above' ? 'bottom-[calc(100%+0.5rem)]' : 'top-[calc(100%+0.5rem)]')
			)}
			style={inline || dialog ? undefined : `max-height: ${resultsMaxHeight}px`}
		>
			<Command.Viewport>
				{#if searching}
					<Command.Loading
						progress={0}
						class="flex items-center justify-center px-4 py-8 text-sm text-base-400"
					>
						Searching…
					</Command.Loading>
				{:else if searchError}
					<div class="px-4 py-8 text-center text-sm text-red-400" role="alert">
						{searchError}
					</div>
				{:else if hasSearched && results.length === 0}
					<Command.Empty forceMount class="px-4 py-8 text-center text-sm text-base-400">
						No movies or TV shows found.
					</Command.Empty>
				{:else if results.length > 0}
					<Command.Group value="Search results">
						<Command.GroupHeading class="sr-only">Search results</Command.GroupHeading>
						<Command.GroupItems class="flex flex-col gap-1">
							{#each results as item, index (mediaKey(item))}
								<Command.Item
									onSelect={() => selectItem(item)}
									value={`${item.title} ${item.creativeWorkType} ${item.tmdbId}`}
									keywords={[item.title, item.creativeWorkType]}
									class="flex cursor-pointer items-center gap-3 rounded-xl p-2 transition-colors outline-none data-selected:bg-white/10"
								>
									<div
										{@attach index === 0 ? warmFirst : undefined}
										class="h-15 w-10 shrink-0 overflow-hidden rounded-md border border-white/10 bg-base-900"
									>
										{#if item.poster}
											<img
												src={posterUrl(item.poster, 'w185')}
												alt="Poster for {item.title}"
												class="size-full object-cover"
											/>
										{/if}
									</div>

									<div class="min-w-0 flex-1">
										<div class="truncate text-base font-semibold text-white">{item.title}</div>
										<div class="mt-0.5 text-sm text-base-400">{details(item)}</div>
									</div>
								</Command.Item>
							{/each}
						</Command.GroupItems>
					</Command.Group>
				{/if}
			</Command.Viewport>
		</Command.List>
	{/if}
</Command.Root>
