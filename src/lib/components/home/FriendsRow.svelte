<script lang="ts">
	import { resolve } from '$app/paths';
	import { goto } from '$app/navigation';
	import { Button, Icon } from '@atmo-dev/kit';
	import { Star } from '@sketchyicons/svelte';
	import ReviewCard from '$lib/components/ReviewCard.svelte';
	import type { ReviewCardModel } from '@atmo-dev/kit/watch-data';
	import { popularAmongFriends, type SkyReview } from '$lib/bluesky';
	import { links, likes } from '$lib/watch-cards';
	import { loginDialog } from '$lib/login.svelte';
	import ReviewArrows from '../ReviewArrows.svelte';
	import HorizontalScroller from '../HorizontalScroller.svelte';
	import PosterActions from '../PosterActions.svelte';
	import SkyCard from '../sky/SkyCard.svelte';
	import Grant from '../sky/Grant.svelte';

	let {
		viewer,
		reviews,
		all = reviews,
		more,
		permission = false,
		loading = false
	}: {
		viewer: string | null;
		reviews: (ReviewCardModel | SkyReview)[];
		all?: (ReviewCardModel | SkyReview)[];
		more: boolean;
		permission?: boolean;
		loading?: boolean;
	} = $props();
	let row = $state<HTMLDivElement>();
	const popular = $derived(popularAmongFriends(all));
	const card =
		'h-[18.375rem] w-[82vw] max-w-sm shrink-0 snap-start rounded-xl border border-white/10 bg-black/25 p-4 lg:w-[calc((100%-1.5rem)/3)] lg:max-w-none';
</script>

<section class="mt-8 text-sm" aria-busy={loading}>
	<div class="mb-4 flex min-h-8.5 items-center gap-2">
		<h2 class="mr-auto text-lg font-semibold tracking-tight">Reviews from friends</h2>
		<ReviewArrows {row} label="reviews from friends" />
		{#if more}<Button
				variant="secondary"
				size="sm"
				href={resolve('/friends/reviews')}
				aria-label="Show all reviews from friends">Show all</Button
			>{/if}
	</div>
	{#if permission}<Grant />{/if}
	{#if reviews.length || loading}
		<HorizontalScroller
			bind:row
			label="Reviews from friends"
			class="h-[19.125rem] items-stretch gap-3 pb-3"
		>
			{#each reviews as review (review.uri)}
				{#if 'post' in review}
					<SkyCard {review} compact />
				{:else}
					<div
						class="relative flex w-[82vw] max-w-sm shrink-0 snap-start lg:w-[calc((100%-1.5rem)/3)] lg:max-w-none"
					>
						<ReviewCard
							review={review.rating ? { ...review, rating: 0 } : review}
							compact
							showItem
							viewerDid={viewer}
							{links}
							{likes}
							onsignin={loginDialog.show}
							onopen={() => {
								const url = links.review(review);
								// eslint-disable-next-line svelte/no-navigation-without-resolve -- Kit resolves the native review path.
								if (url) void goto(url);
							}}
							class={`home-review min-w-0 flex-1 rounded-xl border border-white/10 bg-black/25 backdrop-blur-xl ${review.rating ? '[&_header>div>a:first-child]:pr-11' : ''}`}
						>
							{#snippet posterActions(poster, media)}<PosterActions item={media} variant="more"
									>{@render poster()}</PosterActions
								>{/snippet}
						</ReviewCard>
						{#if review.rating}
							<span
								class="pointer-events-none absolute top-4.5 right-4 inline-flex items-center gap-1 text-xs leading-5 font-semibold"
							>
								<Icon
									img={Star}
									class="size-3.5 text-accent-400 [&_path]:fill-current"
									aria-hidden="true"
								/>
								{review.rating / 2}<span class="sr-only"> out of 5 stars</span>
							</span>
						{/if}
					</div>
				{/if}
			{:else}
				{#each [1, 2, 3] as n (n)}<div class={card} aria-hidden="true">
						<div class="h-16 w-12 rounded bg-white/10"></div>
						<div class="mt-5 h-3 w-3/4 rounded bg-white/5"></div>
					</div>{/each}
			{/each}
			{#if popular.length}
				<div class={card}>
					<h3 class="mb-3 font-semibold">Popular among friends</h3>
					{#each popular as film (film.media.tmdbId)}
						<a
							class="flex gap-2 py-1.5 hover:underline"
							href={resolve('/[kind]/[id]', { kind: 'movie', id: String(film.media.tmdbId) })}
						>
							<span class="truncate">{film.media.title || `Movie ${film.media.tmdbId}`}</span>
							<span class="shrink-0 text-base-400">{film.people.size} friends</span>
						</a>
					{/each}
				</div>
			{/if}
		</HorizontalScroller>
	{/if}
</section>
