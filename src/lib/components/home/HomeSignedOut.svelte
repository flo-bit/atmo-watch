<script lang="ts">
	import type { MediaSummary } from '@atmo-dev/kit/watch-data';
	import { resolve } from '$app/paths';
	import { Button } from '@atmo-dev/kit';
	import Container from '$lib/components/Container.svelte';
	import MediaCollection from '$lib/components/MediaCollection.svelte';
	import HomePosts from '../sky/HomePosts.svelte';
	import ReviewCard from '$lib/components/ReviewCard.svelte';
	import { links, likes } from '$lib/watch-cards';
	import PosterActions from '$lib/components/PosterActions.svelte';
	import { loginDialog } from '$lib/login.svelte';
	import type { ReviewFeedPage } from '$lib/types';

	let {
		data
	}: {
		data: {
			bluesky?: boolean;
			popularThisWeek?: readonly MediaSummary[];
			recentReviews: ReviewFeedPage;
		};
	} = $props();

	let popular = $derived(data.popularThisWeek ?? []);

	// Local snapshots, since "More reviews" appends pages in the browser.
	// svelte-ignore state_referenced_locally
	let reviews = $state([...data.recentReviews.reviews]);
	// svelte-ignore state_referenced_locally
	let cursor = $state<string | null>(data.recentReviews.cursor);
	let loading = $state(false);
	let loadError = $state('');

	async function loadMore() {
		if (loading || !cursor) return;
		const requestedCursor = cursor;
		loading = true;
		loadError = '';
		try {
			const query = new URLSearchParams({ cursor: requestedCursor });
			const response = await fetch(`${resolve('/api/reviews')}?${query}`);
			if (!response.ok) throw new Error();
			const page = (await response.json()) as ReviewFeedPage;
			const loaded = new Set(reviews.map((review) => review.uri));
			reviews = [...reviews, ...page.reviews.filter((review) => !loaded.has(review.uri))];
			cursor = page.cursor === requestedCursor ? null : page.cursor;
		} catch {
			loadError = 'Could not load more reviews.';
		} finally {
			loading = false;
		}
	}
</script>

<main class="min-h-dvh bg-base-950 pb-12 text-base-50">
	<section class="pt-16 sm:pt-28 lg:pt-36">
		<Container class="px-4">
			<h1 class="text-3xl font-bold tracking-tight text-white sm:text-5xl">
				Log, rate and review what you watch.
			</h1>
			<p class="mt-3 max-w-xl text-base text-base-300 sm:text-lg">
				It all lives in your own Atmosphere account (your Bluesky account works), and your
				Letterboxd history can come with you.
			</p>
			<div class="mt-6 flex flex-wrap items-center gap-3">
				<Button size="lg" onclick={() => loginDialog.show()}>Sign in</Button>
				<Button size="lg" variant="secondary" href={resolve('/import')}>
					Import from Letterboxd
				</Button>
			</div>
		</Container>
	</section>

	<Container class="px-4">
		{#if popular.length > 0}
			<MediaCollection title="Popular this week" items={popular} class="mt-14 sm:mt-20" />
		{/if}

		{#if data.bluesky}<HomePosts viewer={null} class="mt-12" />{/if}
		<section
			class={`mt-12 text-sm text-white ${popular.length > 0 ? 'border-t border-white/10 pt-8' : ''}`}
		>
			<h2 class="text-lg font-semibold tracking-tight">Recent reviews</h2>

			{#if reviews.length > 0}
				<div class="mt-4 flex flex-col gap-4">
					{#each reviews as review (review.uri)}
						<ReviewCard {review} class="px-0 sm:px-0" {links} {likes} onsignin={loginDialog.show}>
							{#snippet posterActions(poster, media)}
								<PosterActions item={media} variant="more">{@render poster()}</PosterActions>
							{/snippet}
						</ReviewCard>
					{/each}
				</div>

				{#if cursor}
					<div class="mt-6 flex items-center gap-3 text-xs text-base-400" aria-live="polite">
						<Button
							variant="secondary"
							size="sm"
							{loading}
							onclick={loadMore}
							aria-label="Show more reviews">Show more</Button
						>
						{#if loadError}<span>{loadError}</span>{/if}
					</div>
				{/if}
			{:else}
				<p class="mt-4 text-base-400">No reviews right now.</p>
			{/if}
		</section>
	</Container>
</main>
