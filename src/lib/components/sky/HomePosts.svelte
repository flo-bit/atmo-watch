<script lang="ts">
	import { Button, Tabs } from '@atmo-dev/kit';
	import ReviewArrows from '../ReviewArrows.svelte';
	import { untrack } from 'svelte';
	import { loadPosts } from '$lib/bluesky.remote';
	import type { SkyPage } from '$lib/bluesky';
	import HorizontalScroller from '../HorizontalScroller.svelte';
	import SkyCard from './SkyCard.svelte';
	import Grant from './Grant.svelte';

	let { viewer, class: className = '' }: { viewer: string | null; class?: string } = $props();
	const id = $props.id();
	const items = [
		{ value: 'popular', label: 'Popular' },
		{ value: 'critics', label: 'Critics' },
		{ value: 'newest', label: 'Latest' }
	] as const;
	type Sort = (typeof items)[number]['value'];
	let sort = $state<Sort>('popular');
	let expanded = $state(false);
	let result = $state.raw<SkyPage>();
	let busy = $state(true),
		failed = $state(false);
	let row = $state<HTMLDivElement>();
	const request = $derived({ viewer, sort });
	let nearby = $state(false);
	function observe(el: HTMLElement) {
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					observer.disconnect();
					nearby = true;
				}
			},
			{ rootMargin: '500px' }
		);
		observer.observe(el);
		return () => observer.disconnect();
	}
	$effect(() => {
		if (!nearby) return;
		const current = request;
		untrack(() => {
			result = undefined;
			void load(current);
		});
	});
	async function load(current: typeof request, cursor?: string) {
		busy = true;
		failed = false;
		try {
			const page = await loadPosts({ ...current, cursor });
			if (current !== request) return;
			const old = cursor && result && !page.permission ? result.reviews : [];
			const seen = new Set(old.map((r) => r.uri));
			result = { ...page, reviews: [...old, ...page.reviews.filter((r) => !seen.has(r.uri))] };
		} catch {
			if (current === request) failed = true;
		} finally {
			if (current === request) busy = false;
		}
	}
</script>

<section
	class={`relative border-t border-white/10 pt-8 text-sm text-white ${className}`}
	aria-labelledby={`${id}-heading`}
	{@attach observe}
>
	<div class="mb-4 flex min-h-8.5 items-center gap-2">
		<h2 id={`${id}-heading`} class="mr-auto text-lg font-semibold tracking-tight">On Bluesky</h2>
		{#if !expanded}<ReviewArrows {row} label="Bluesky reviews" />{/if}
		{#if expanded || result?.reviews.length || result?.cursor}
			<Button
				variant="secondary"
				size="sm"
				aria-controls={id}
				aria-expanded={expanded}
				onclick={() => (expanded = !expanded)}>{expanded ? 'Show less' : 'Show all'}</Button
			>
		{/if}
	</div>
	<Tabs
		{items}
		label="Bluesky reviews"
		bind:value={sort}
		class="max-sm:[&>[role=tablist]]:mb-4 sm:[&>[role=tablist]]:absolute sm:[&>[role=tablist]]:top-7 sm:[&>[role=tablist]]:left-32 [&>[role=tabpanel]]:pt-0"
	>
		{#snippet children(value)}
			{#if value === sort}
				<div {id} aria-busy={busy}>
					{#if result?.permission}<Grant />
					{:else if result?.reviews.length}
						{#if expanded}
							<div class="divide-y divide-white/10">
								{#each result.reviews as review (review.uri)}<div class="py-5 first:pt-1">
										<SkyCard {review} />
									</div>{/each}
							</div>
						{:else}
							<HorizontalScroller bind:row label="Bluesky reviews" class="items-stretch gap-3 pb-3">
								{#each result.reviews as review (review.uri)}<SkyCard {review} compact />{/each}
							</HorizontalScroller>
						{/if}
					{:else if busy}
						<div class="flex gap-3 overflow-hidden pb-3" role="status">
							<span class="sr-only">Loading reviews…</span>
							{#each [1, 2, 3] as card (card)}
								<div
									aria-hidden="true"
									class="h-[18.375rem] w-[82vw] max-w-sm shrink-0 rounded-xl border border-white/10 bg-black/25 p-4 lg:w-[calc((100%-1.5rem)/3)] lg:max-w-none"
								>
									<div class="flex gap-3">
										<div class="h-18 w-12 rounded-md bg-white/10"></div>
										<div class="mt-1 h-4 w-1/2 rounded bg-white/10"></div>
									</div>
									<div class="mt-5 h-3 rounded bg-white/5"></div>
									<div class="mt-3 h-3 w-3/4 rounded bg-white/5"></div>
								</div>
							{/each}
						</div>
					{:else if !failed && !result?.cursor}<p role="status" class="text-base-400">
							No reviews yet.
						</p>{/if}
					{#if failed}
						<div class="flex items-center gap-3">
							<p role="status">Could not load reviews.</p>
							<Button
								size="sm"
								variant="secondary"
								onclick={() => load(request, result?.cursor ?? undefined)}>Retry</Button
							>
						</div>
					{:else if result?.cursor && (expanded || !result.reviews.length)}
						<Button
							variant="secondary"
							size="sm"
							loading={busy}
							aria-label="Show more reviews"
							onclick={() => load(request, result?.cursor ?? undefined)}>Show more</Button
						>
					{/if}
				</div>
			{/if}
		{/snippet}
	</Tabs>
</section>
