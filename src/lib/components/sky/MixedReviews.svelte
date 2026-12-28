<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import FriendsRow from '../home/FriendsRow.svelte';
	import { Button } from '@atmo-dev/kit';
	import ReviewCard from '$lib/components/ReviewCard.svelte';
	import type { ReviewCardModel } from '@atmo-dev/kit/watch-data';
	import { loginDialog } from '$lib/login.svelte';
	import { links, likes } from '$lib/watch-cards';
	import PosterActions from '../PosterActions.svelte';
	import SkyCard from './SkyCard.svelte';
	import Grant from './Grant.svelte';
	import { loadPosts } from '$lib/bluesky.remote';
	import { mix, type SkyReview } from '$lib/bluesky';
	let {
		viewer,
		actor,
		native = [],
		more = false,
		loadMore,
		nativeError = false,
		home = false,
		onVisibleReviews,
		empty
	}: {
		viewer: string | null;
		actor?: string;
		native?: ReviewCardModel[];
		more?: boolean;
		loadMore?: () => Promise<void>;
		nativeError?: boolean;
		home?: boolean;
		onVisibleReviews?: (uris: string[]) => void;
		empty?: Snippet;
	} = $props();
	let sky = $state<SkyReview[]>([]),
		cursor = $state<string | null>(null),
		permission = $state(false),
		loading = $state(true),
		failed = $state(false);
	let source = $state('All');
	async function fetchSky() {
		failed = false;
		try {
			const page = await loadPosts({
				viewer,
				actor,
				sort: actor ? 'newest' : 'following',
				cursor: cursor ?? undefined
			});
			const seen = new Set(sky.map((r) => r.uri));
			sky = [...sky, ...page.reviews.filter((r) => !seen.has(r.uri))];
			permission = !!page.permission;
			cursor = page.cursor;
		} catch {
			failed = true;
		}
	}
	onMount(() => {
		void fetchSky().finally(() => (loading = false));
	});
	// Only show the overlapping timeline until the older page of the limiting
	// source is available. Loading more must not insert items above the reader.
	const nativeEnd = $derived(
		more && native.length ? Date.parse(native.at(-1)!.createdAt) : -Infinity
	);
	const skyEnd = $derived(cursor ? Date.parse(JSON.parse(cursor)[0]) : -Infinity);
	const combined = $derived(mix(native, sky));
	const reviews = $derived(
		home
			? combined.slice(0, 12)
			: source === 'Bluesky'
				? sky
				: source === 'Watch'
					? native
					: combined.filter((r) => Date.parse(r.createdAt) >= Math.max(nativeEnd, skyEnd))
	);
	// Only suppress duplicates in Recent reviews for rows actually shown above it.
	$effect(() => {
		const report = onVisibleReviews;
		if (!report) return;
		report(reviews.map((review) => review.uri));
		return () => report([]);
	});
	const hasMore = $derived((more && source !== 'Bluesky') || (cursor && source !== 'Watch'));
	async function next() {
		if (loading) return;
		loading = true;
		try {
			if (source === 'Bluesky' || (source === 'All' && cursor && (!more || skyEnd >= nativeEnd)))
				await fetchSky();
			else await loadMore?.();
		} finally {
			loading = false;
		}
	}
</script>

{#if home}
	{#if loading || reviews.length || permission || hasMore}
		<FriendsRow
			{viewer}
			{reviews}
			all={combined}
			more={!!hasMore || combined.length > reviews.length}
			{loading}
			{permission}
		/>
	{:else}
		{@render empty?.()}
	{/if}
{:else}
	<section class={actor ? 'mt-4 space-y-5 text-sm' : 'mt-8 space-y-5 text-sm'}>
		{#if actor}<div class="flex gap-4">
				{#each ['All', 'Watch', 'Bluesky'] as choice (choice)}<button
						aria-pressed={source === choice}
						class="py-1 font-semibold text-base-400 aria-pressed:text-white"
						onclick={() => (source = choice)}>{choice}</button
					>{/each}
			</div>{/if}
		{#if permission && source !== 'Watch'}<Grant />{/if}
		{#each reviews as review (review.uri)}
			{#if 'post' in review}<SkyCard {review} profile={actor === review.post.author.did} />
			{:else}<ReviewCard
					{review}
					viewerDid={viewer}
					class={actor === review.author.did
						? 'px-0 sm:px-0 [&_header_a:has(>[role=img])]:hidden'
						: 'px-0 sm:px-0'}
					{links}
					{likes}
					onsignin={loginDialog.show}
				>
					{#snippet posterActions(poster, media)}<PosterActions item={media} variant="more"
							>{@render poster()}</PosterActions
						>{/snippet}
				</ReviewCard>{/if}
		{/each}
		{#if hasMore}<Button
				variant="secondary"
				size="sm"
				{loading}
				onclick={next}
				aria-label="Show more reviews">Show more</Button
			>{/if}
		{#if (failed && source !== 'Watch') || (nativeError && source !== 'Bluesky')}<p role="status">
				Could not load some reviews.
			</p>
		{:else if !reviews.length && !loading && !permission && !hasMore}<p class="text-base-400">
				{actor
					? 'No reviews yet.'
					: 'None of the people you follow have written a review here yet.'}
			</p>{/if}
	</section>
{/if}
