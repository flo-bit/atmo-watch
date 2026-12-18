<script lang="ts">
	import MoviePostsSkeleton from './MoviePostsSkeleton.svelte';
	import { Button, Icon, Popover, Select } from '@atmo-dev/kit';
	import { ChevronLeft, ChevronRight } from '@sketchyicons/svelte';
	import { loadPosts } from '$lib/bluesky.remote';
	import type { SkyPage, SkyReview } from '$lib/bluesky';
	import HorizontalScroller from '../HorizontalScroller.svelte';
	import SkyCard from './SkyCard.svelte';
	import Grant from './Grant.svelte';
	let { viewer, movieId }: { viewer: string | null; movieId: number } = $props();
	type Sort = 'friends' | 'popular' | 'newest' | 'following' | 'critics';
	const batch = 12;
	const id = $props.id();
	let sort = $derived<Sort>(viewer ? 'friends' : 'popular');
	let selected = $state<string>();
	let result = $state<SkyPage>(),
		reviews = $state<SkyReview[]>([]),
		limit = $state(batch),
		busy = $state(false),
		shown = $state(false),
		failed = $state(false);
	let sentiment = $state<SkyPage['sentiment']>();
	let rowOffset = 0;
	let expanded = $state(false),
		row = $state<HTMLElement>(),
		previous = $state(false),
		next = $state(false);
	async function load(order: Sort, cursor?: string) {
		if (busy) return;
		busy = true;
		failed = false;
		try {
			const page = await loadPosts({ movieId, viewer, sort: order, cursor });
			const old = cursor ? reviews : [];
			const seen = new Set(old.map((r) => r.uri));
			reviews = [...old, ...page.reviews.filter((r) => !seen.has(r.uri))];
			if (!cursor) sentiment = page.sentiment;
			shown ||= !!reviews.length;
			result = page;
			if (order !== sort) rowOffset = 0;
			sort = order;
			limit = cursor ? limit + batch : batch;
		} catch {
			failed = true;
		} finally {
			selected = sort;
			busy = false;
		}
	}
	function observe(el: Element) {
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) {
					observer.disconnect();
					void load(sort);
				}
			},
			{ rootMargin: '500px' }
		);
		observer.observe(el);
		return () => observer.disconnect();
	}
	function track(wrapper: HTMLElement) {
		const scroller = wrapper.querySelector<HTMLElement>('[aria-label="Bluesky reviews"]')!;
		row = scroller;
		scroller.scrollLeft = rowOffset;
		function update() {
			rowOffset = scroller.scrollLeft;
			previous = scroller.scrollLeft > 1;
			next = scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1;
		}
		const observer = new ResizeObserver(update);
		observer.observe(scroller);
		scroller.addEventListener('scroll', update, { passive: true });
		return () => {
			observer.disconnect();
			scroller.removeEventListener('scroll', update);
			row = undefined;
			previous = false;
			next = false;
		};
	}
	function step(direction: number) {
		if (!row) return;
		row.scrollBy({
			left: direction * row.clientWidth,
			behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
		});
	}
</script>

<div {@attach observe}></div>
{#if !result && !failed}<MoviePostsSkeleton />
{:else if !result && failed}
	<div class="mt-10 flex items-center gap-3 border-t border-white/10 pt-6 text-sm">
		<p role="status" class="text-base-400">Could not load Bluesky reviews.</p>
		<Button variant="secondary" size="sm" onclick={() => load(sort)}>Retry</Button>
	</div>
{:else if result?.permission}<div class="mt-8"><Grant /></div>
{:else if shown}
	<section class="mt-10 border-t border-white/10 pt-6 text-sm text-white">
		<div class="flex flex-wrap items-center gap-2">
			<div class={['mr-auto flex items-center gap-3', expanded && 'w-full sm:w-auto']}>
				<h2 class="text-lg font-semibold tracking-tight">On Bluesky</h2>
				{#if sentiment}
					{@const sample = sentiment}
					{@const total = sample.positive + sample.mixed + sample.negative}
					<Popover aria-label="Estimated sentiment" class="max-w-64 text-sm">
						{#snippet trigger({ props })}
							<button
								{...props}
								class="cursor-pointer rounded-sm py-1 text-xs text-base-300 underline decoration-dotted underline-offset-4 hover:text-white"
								>{Math.round((100 * sample.positive) / total)}% positive</button
							>
						{/snippet}
						Estimated sentiment from a sample of {total} posts: {sample.positive} positive, {sample.mixed}
						mixed, {sample.negative} negative.
					</Popover>
				{/if}
			</div>
			{#if !expanded && (previous || next)}
				<div class="hidden gap-1 sm:flex">
					<Button
						variant="ghost"
						size="icon"
						class="size-8"
						aria-label="Previous Bluesky reviews"
						disabled={!previous}
						onclick={() => step(-1)}><Icon img={ChevronLeft} size={16} /></Button
					>
					<Button
						variant="ghost"
						size="icon"
						class="size-8"
						aria-label="Next Bluesky reviews"
						disabled={!next}
						onclick={() => step(1)}><Icon img={ChevronRight} size={16} /></Button
					>
				</div>
			{/if}
			{#if expanded}
				<Select
					class="h-8.5 min-h-0 rounded-lg bg-none py-1 pr-9 pl-3 text-xs"
					aria-label="Sort Bluesky posts"
					bind:value={selected}
					disabled={busy}
					onchange={(event) => load(event.currentTarget.value as Sort)}
				>
					{#if viewer}<option value="friends">Friends first</option>{/if}<option value="popular"
						>Popular</option
					><option value="newest">Newest</option>
					{#if viewer}<option value="following">Following</option>{/if}{#if result?.critics}<option
							value="critics">Critics</option
						>{/if}
				</Select>
			{/if}
			<Button
				variant="secondary"
				size="sm"
				aria-controls={id}
				aria-expanded={expanded}
				onclick={() => (expanded = !expanded)}>{expanded ? 'Show less' : 'Show all'}</Button
			>
		</div>
		<div {id} class="mt-4">
			{#if expanded}
				<div class="divide-y divide-white/10">
					{#each reviews.slice(0, limit) as review (review.uri)}<div class="py-5 first:pt-1">
							<SkyCard {review} movie />
						</div>{/each}
				</div>
				{#if reviews.length > limit || result?.cursor}<Button
						variant="secondary"
						size="sm"
						loading={busy}
						aria-label="Show more posts"
						onclick={() =>
							reviews.length > limit ? (limit += batch) : load(sort, result?.cursor ?? undefined)}
						>Show more</Button
					>{/if}
			{:else if reviews.length}
				{#key sort}
					<div {@attach track}>
						<HorizontalScroller
							label="Bluesky reviews"
							class="min-h-[17.625rem] items-stretch gap-3 pb-3"
						>
							{#each reviews.slice(0, batch) as review (review.uri)}<SkyCard
									{review}
									movie
									compact
								/>{/each}
						</HorizontalScroller>
					</div>
				{/key}
			{/if}
			{#if !reviews.length}<p class="text-base-400">No matching posts.</p>{/if}
			{#if failed}<p role="status">Could not load posts.</p>{/if}
		</div>
	</section>
{/if}
