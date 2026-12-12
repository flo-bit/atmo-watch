<script lang="ts">
	import {
		mediaKey,
		type MediaSummary,
		posterUrl,
		slugify,
		toMediaRouteKind
	} from '@atmo-dev/kit/watch-data';
	import { resolve } from '$app/paths';
	import { Button, Icon } from '@atmo-dev/kit';
	import { ChevronRight } from '@sketchyicons/svelte';
	import Container from '$lib/components/Container.svelte';
	import HorizontalScroller from '$lib/components/HorizontalScroller.svelte';
	import MediaCollection from '$lib/components/MediaCollection.svelte';
	import { PosterPlaceholder, ReviewCard } from '@atmo-dev/kit/watch';
	import { rowImages } from '$lib/row-images';
	import { links, likes } from '$lib/watch-cards';
	import { loginDialog } from '$lib/login.svelte';
	import type { FriendsHome, loadViewerHome } from '$lib/home-signed-in.server';
	import type { ReviewFeedPage } from '$lib/types';
	import FriendActivityCard from './FriendActivityCard.svelte';
	import PosterActions from '$lib/components/PosterActions.svelte';

	let {
		data
	}: {
		data: {
			did: string | null;
			popularThisWeek?: readonly MediaSummary[];
			recentReviews: ReviewFeedPage;
			viewer: Awaited<ReturnType<typeof loadViewerHome>> | null;
			friends: Promise<FriendsHome> | null;
		};
	} = $props();

	const activityImages = rowImages();
	const watchlistImages = rowImages();
	let viewer = $derived(data.viewer);
	let watchlist = $derived(viewer?.watchlist ?? []);
	let popular = $derived(data.popularThisWeek ?? []);
	let friendReviewUris = $state(new Set<string>());
	$effect(() => {
		let current = true;
		void data.friends?.then((friends) => {
			if (current) friendReviewUris = new Set(friends.reviews.map((review) => review.uri));
		});
		return () => {
			current = false;
		};
	});
	let watchlistUrl = $derived(
		data.did ? `${resolve('/profile/[actor]', { actor: data.did })}?tab=watchlist` : undefined
	);

	// Local snapshots, since "More reviews" appends pages in the browser.
	// svelte-ignore state_referenced_locally
	let reviews = $state([...data.recentReviews.reviews]);
	let communityReviews = $derived(reviews.filter((review) => !friendReviewUris.has(review.uri)));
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

	function mediaUrl(item: MediaSummary) {
		return resolve('/[kind]/[id]', {
			kind: toMediaRouteKind(item.creativeWorkType),
			id: `${item.tmdbId}-${slugify(item.title)}`
		});
	}

	const sectionClass = 'border-t border-white/10 pt-8';
	const headingClass = 'text-lg font-semibold tracking-tight text-white';
	const linkClass =
		'underline decoration-base-600 underline-offset-4 hover:text-white hover:decoration-base-300';
</script>

<main class="min-h-dvh bg-base-950 pt-10 pb-12 text-base-50 sm:pt-16">
	<Container class="space-y-12 px-4">
		<div>
			<h1 class="text-2xl font-bold tracking-tight text-white sm:text-3xl">
				Welcome back{viewer?.name ? `, ${viewer.name}` : ''}.
			</h1>

			{#await data.friends}
				<div aria-busy="true" aria-label="Loading what your friends watched" class="mt-8">
					<div class="h-5 w-40 animate-pulse rounded bg-base-900"></div>
					<div class="mt-4 grid grid-cols-3 gap-3 sm:grid-cols-4 sm:gap-4 lg:grid-cols-6">
						{#each [0, 1, 2, 3, 4, 5] as index (index)}
							<div
								class={[
									'aspect-2/3 animate-pulse rounded-md bg-base-900',
									index >= 3 && 'hidden sm:block',
									index >= 4 && 'sm:hidden lg:block'
								]}
							></div>
						{/each}
					</div>
				</div>
			{:then friends}
				{#if friends && (friends.activity.length > 0 || friends.reviews.length > 0)}
					{#if friends.activity.length > 0}
						<section aria-labelledby="friends-activity" class="mt-8">
							<h2 id="friends-activity" class={headingClass}>New from friends</h2>
							<HorizontalScroller
								class="mt-4 gap-3 pb-1 sm:grid sm:grid-cols-4 sm:gap-4 sm:overflow-visible sm:pb-0 lg:grid-cols-6"
								label="New from friends"
							>
								{#each friends.activity as entry, index (entry.uri)}
									<div
										class="w-28 shrink-0 snap-start sm:w-auto sm:min-w-0"
										{@attach activityImages.observe(index)}
									>
										<FriendActivityCard {entry} showImages={activityImages.ready(index)} />
									</div>
								{/each}
							</HorizontalScroller>
						</section>
					{/if}

					{#if friends.reviews.length > 0}
						<section
							aria-labelledby="friends-reviews"
							class={friends.activity.length > 0 ? `mt-12 ${sectionClass}` : 'mt-8'}
						>
							<h2 id="friends-reviews" class={headingClass}>Reviews from friends</h2>
							<div class="mt-4 flex flex-col gap-4 text-sm">
								{#each friends.reviews as review (review.uri)}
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
							{#if friends.moreReviews}
								<a
									href={resolve('/friends/reviews')}
									class="mt-5 inline-flex h-8 items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.07] px-3 text-xs font-semibold text-white transition-colors hover:bg-white/[0.12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
								>
									show more
									<Icon img={ChevronRight} class="size-3.5" />
								</a>
							{/if}
						</section>
					{/if}
				{:else if friends?.error}
					<p class="mt-2 text-sm text-base-400" role="status">
						Could not load what the people you follow watched.
					</p>
				{:else}
					<p class="mt-2 text-sm text-base-400">
						{friends?.followsCount
							? 'None of the people you follow log films here yet.'
							: 'Follow people with your Atmosphere account to see what they watch.'}
						{#if viewer && !viewer.hasLogged}
							<a href={resolve('/import')} class={linkClass}>Import from Letterboxd</a>
						{/if}
					</p>
				{/if}
			{/await}
		</div>

		{#if watchlist.length > 0 && watchlistUrl}
			<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved profile path plus a tab query -->
			<section aria-labelledby="your-watchlist" class={sectionClass}>
				<div class="flex items-baseline justify-between gap-4">
					<h2 id="your-watchlist" class={headingClass}>
						<a href={watchlistUrl} class="hover:text-accent-300">Your watchlist</a>
					</h2>
					<a href={watchlistUrl} class="text-xs text-base-400 hover:text-white">See all</a>
				</div>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
				<HorizontalScroller class="mt-4 gap-3 pb-1" label="Your watchlist">
					{#each watchlist as item, index (mediaKey(item))}
						<div class="w-24 shrink-0 snap-start sm:w-28" {@attach watchlistImages.observe(index)}>
							<PosterActions {item}>
								<a
									href={mediaUrl(item)}
									aria-label={item.title}
									class="block overflow-hidden rounded-md border border-base-800 bg-base-900/50 transition-opacity hover:opacity-75"
								>
									<span class="block aspect-2/3">
										{#if item.poster && watchlistImages.ready(index)}
											<img
												src={posterUrl(item.poster, 'w185')}
												alt=""
												class="size-full object-cover"
												loading="lazy"
												draggable="false"
											/>
										{:else}
											<PosterPlaceholder title={item.title} year={item.year} />
										{/if}
									</span>
								</a>
							</PosterActions>
						</div>
					{/each}
				</HorizontalScroller>
			</section>
		{/if}

		{#if popular.length > 0}
			<MediaCollection title="Popular this week" items={popular} class={sectionClass} />
		{/if}

		{#if communityReviews.length > 0}
			<section aria-labelledby="recent-reviews" class={`text-sm ${sectionClass}`}>
				<h2 id="recent-reviews" class={headingClass}>Recent reviews</h2>
				<div class="mt-4 flex flex-col gap-4">
					{#each communityReviews as review (review.uri)}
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
				{#if cursor}
					<div class="mt-6 flex items-center gap-3 text-xs text-base-400" aria-live="polite">
						<Button variant="secondary" size="sm" {loading} onclick={loadMore}>More reviews</Button>
						{#if loadError}<span>{loadError}</span>{/if}
					</div>
				{/if}
			</section>
		{/if}
	</Container>
</main>
