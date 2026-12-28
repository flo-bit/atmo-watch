<script lang="ts">
	import {
		mediaKey,
		type MediaSummary,
		posterUrl,
		slugify,
		toMediaRouteKind
	} from '@atmo-dev/kit/watch-data';
	import { resolve } from '$app/paths';
	import { Button } from '@atmo-dev/kit';
	import Container from '$lib/components/Container.svelte';
	import HorizontalScroller from '$lib/components/HorizontalScroller.svelte';
	import MediaCollection from '$lib/components/MediaCollection.svelte';
	import { PosterPlaceholder } from '@atmo-dev/kit/watch';
	import ReviewCard from '$lib/components/ReviewCard.svelte';
	import { rowImages } from '$lib/row-images';
	import { links, likes } from '$lib/watch-cards';
	import { loginDialog } from '$lib/login.svelte';
	import type { FriendsHome, loadViewerHome } from '$lib/home-signed-in.server';
	import type { ReviewFeedPage } from '$lib/types';
	import MixedReviews from '../sky/MixedReviews.svelte';
	import HomePosts from '../sky/HomePosts.svelte';
	import FriendActivityCard from './FriendActivityCard.svelte';
	import FriendsRow from './FriendsRow.svelte';
	import ReviewArrows from '../ReviewArrows.svelte';
	import PosterActions from '$lib/components/PosterActions.svelte';

	let {
		data
	}: {
		data: {
			did: string | null;
			bluesky?: boolean;
			popularThisWeek?: readonly MediaSummary[];
			recentReviews: ReviewFeedPage;
			viewer: Awaited<ReturnType<typeof loadViewerHome>> | null;
			friends: Promise<FriendsHome> | null;
		};
	} = $props();

	const activityImages = rowImages();
	let activityRow = $state<HTMLDivElement>();
	const activityWidth =
		'w-28 shrink-0 snap-start sm:w-[calc((100%-3rem)/4)] lg:w-[calc((100%-5rem)/6)]';
	const watchlistImages = rowImages();
	let viewer = $derived(data.viewer);
	let watchlist = $derived(viewer?.watchlist ?? []);
	let popular = $derived(data.popularThisWeek ?? []);
	let friendReviewUris = $state(new Set<string>());
	function setVisibleFriends(uris: string[]) {
		friendReviewUris = new Set(uris);
	}
	$effect(() => {
		if (data.bluesky) return;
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
					<div class="flex h-8 items-center"><div class="h-5 w-40 rounded bg-base-900"></div></div>
					<div class="mt-4 flex gap-3 overflow-hidden pb-1 sm:gap-4 sm:pb-0">
						{#each [0, 1, 2, 3, 4, 5] as index (index)}
							<div class={activityWidth}>
								<div class="aspect-2/3 rounded-md bg-base-900"></div>
								<div class="mt-2 h-5 w-3/4 rounded bg-base-900"></div>
							</div>
						{/each}
					</div>
				</div>
				{#if data.bluesky}<FriendsRow viewer={data.did} reviews={[]} more={false} loading />{/if}
			{:then friends}
				{#snippet onboarding()}
					<p class="mt-2 text-sm text-base-400">
						{friends?.followsCount
							? 'None of the people you follow log films here yet.'
							: 'Follow people with your Atmosphere account to see what they watch.'}
						{#if viewer && !viewer.hasLogged}<a href={resolve('/import')} class={linkClass}
								>Import from Letterboxd</a
							>{/if}
					</p>
				{/snippet}
				{#if friends && (friends.activity.length > 0 || friends.reviews.length > 0 || (data.bluesky && !friends.error && friends.followsCount > 0))}
					{#if friends.activity.length > 0}
						<section aria-labelledby="friends-activity" class="mt-8">
							<div class="flex min-h-8 items-center justify-between">
								<h2 id="friends-activity" class={headingClass}>New from friends</h2>
								<ReviewArrows row={activityRow} label="activity from friends" />
							</div>
							<HorizontalScroller
								bind:row={activityRow}
								class="mt-4 gap-3 pb-1 sm:gap-4 sm:pb-0"
								label="New from friends"
							>
								{#each friends.activity as entry, index (entry.uri)}
									<div class={activityWidth} {@attach activityImages.observe(index)}>
										<FriendActivityCard {entry} showImages={activityImages.ready(index)} />
									</div>
								{/each}
							</HorizontalScroller>
						</section>
					{/if}

					{#if data.bluesky}
						<MixedReviews
							home
							viewer={data.did}
							onVisibleReviews={setVisibleFriends}
							native={friends.reviews}
							more={friends.moreReviews}
							empty={friends.activity.length ? undefined : onboarding}
						/>
					{:else if friends.reviews.length > 0}
						<FriendsRow viewer={data.did} reviews={friends.reviews} more={friends.moreReviews} />
					{/if}
				{:else if friends?.error}
					<p class="mt-2 text-sm text-base-400" role="status">
						Could not load what the people you follow watched.
					</p>
				{:else}
					{@render onboarding()}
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

		{#if data.bluesky}{#key data.did}<HomePosts viewer={data.did} />{/key}{/if}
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
			</section>
		{/if}
	</Container>
</main>
