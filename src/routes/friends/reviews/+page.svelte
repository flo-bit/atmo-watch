<script lang="ts">
	import { resolve } from '$app/paths';
	import { Button } from '@atmo-dev/kit';
	import MixedReviews from '$lib/components/sky/MixedReviews.svelte';
	import Container from '$lib/components/Container.svelte';
	import ReviewCard from '$lib/components/ReviewCard.svelte';
	import { links, likes } from '$lib/watch-cards';
	import PosterActions from '$lib/components/PosterActions.svelte';
	import { loginDialog } from '$lib/login.svelte';
	import type { FriendReviewsPage } from '$lib/home-signed-in.server';
	import type { ReviewCardModel } from '@atmo-dev/kit/watch-data';
	import type { ReviewFeedPage } from '$lib/types';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	// Pages appended in the browser, per first page.
	let more = $state<ReviewCardModel[]>([]);
	let cursor = $state<string | null | undefined>(undefined);
	let loading = $state(false);
	let loadError = $state('');

	$effect(() => {
		void data.reviews;
		more = [];
		cursor = undefined;
		loadError = '';
	});

	async function loadMore(first: FriendReviewsPage) {
		const requestedCursor = cursor === undefined ? first.cursor : cursor;
		if (loading || !requestedCursor) return;
		loading = true;
		loadError = '';
		try {
			const query = new URLSearchParams({ cursor: requestedCursor });
			const response = await fetch(`${resolve('/api/friends/reviews')}?${query}`);
			if (!response.ok) throw new Error();
			const page = (await response.json()) as ReviewFeedPage;
			const loaded = new Set([...first.reviews, ...more].map((review) => review.uri));
			more = [...more, ...page.reviews.filter((review) => !loaded.has(review.uri))];
			cursor = page.cursor === requestedCursor ? null : page.cursor;
		} catch {
			loadError = 'Could not load more reviews.';
		} finally {
			loading = false;
		}
	}
</script>

<svelte:head>
	<title>Reviews from friends | atmo.watch</title>
	<meta name="robots" content="noindex, nofollow" />
</svelte:head>

<main class="min-h-dvh bg-base-950 pt-10 pb-12 text-base-50 sm:pt-16">
	<Container class="px-4">
		<h1 class="text-2xl font-bold tracking-tight text-white sm:text-3xl">Reviews from friends</h1>

		{#if !data.reviews}
			<p class="mt-4 text-base-300">Log in to see what the people you follow wrote.</p>
			<Button class="mt-6" onclick={() => loginDialog.show()}>Log in</Button>
		{:else}
			{#await data.reviews}
				<div aria-busy="true" aria-label="Loading reviews" class="mt-8 flex flex-col gap-6">
					{#each [0, 1, 2] as index (index)}
						<div class="h-24 animate-pulse rounded-md bg-base-900"></div>
					{/each}
				</div>
			{:then first}
				{#if data.bluesky && !first.error && first.followsCount > 0}
					{#key first}<MixedReviews
							viewer={data.did}
							native={[...first.reviews, ...more]}
							more={!!(cursor === undefined ? first.cursor : cursor)}
							loadMore={() => loadMore(first)}
							nativeError={first.error || !!loadError}
						/>{/key}
				{:else if first.reviews.length > 0}
					<div class="mt-8 flex flex-col gap-4 text-sm">
						{#each [...first.reviews, ...more] as review (review.uri)}
							<ReviewCard
								{review}
								viewerDid={data.did}
								class="px-0 sm:px-0"
								{links}
								{likes}
								onsignin={loginDialog.show}
							>
								{#snippet posterActions(poster, media)}
									<PosterActions item={media} variant="more">{@render poster()}</PosterActions>
								{/snippet}
							</ReviewCard>
						{/each}
					</div>
					{#if cursor === undefined ? first.cursor : cursor}
						<div class="mt-6 flex items-center gap-3 text-xs text-base-400" aria-live="polite">
							<Button
								variant="secondary"
								size="sm"
								{loading}
								onclick={() => loadMore(first)}
								aria-label="Show more reviews"
							>
								Show more
							</Button>
							{#if loadError}<span>{loadError}</span>{/if}
						</div>
					{/if}
				{:else if first.error}
					<p class="mt-4 text-sm text-base-400" role="status">
						Could not load reviews from the people you follow.
					</p>
				{:else}
					<p class="mt-4 text-sm text-base-400">
						{first.followsCount
							? 'None of the people you follow have written a review here yet.'
							: 'Follow people with your Atmosphere account to see their reviews.'}
					</p>
				{/if}
			{/await}
		{/if}
	</Container>
</main>
