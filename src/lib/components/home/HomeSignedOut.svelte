<script lang="ts">
	import { resolve } from '$app/paths';
	import { Button } from '@atmo-dev/kit';
	import Container from '$lib/components/Container.svelte';
	import MediaCollection from '$lib/components/MediaCollection.svelte';
	import Review from '$lib/components/Review.svelte';
	import { backdropUrl } from '$lib/images';
	import { loginDialog } from '$lib/login.svelte';
	import type { MediaImage, MediaSummary, ReviewFeedPage } from '$lib/types';
	import { slugify, toMediaRouteKind } from '$lib/utils';

	type HeroMedia = MediaSummary & { backdrop: MediaImage | null };

	let {
		data
	}: {
		data: {
			topRated: readonly { item: HeroMedia }[];
			popularThisWeek?: readonly HeroMedia[];
			recentReviews: ReviewFeedPage;
		};
	} = $props();

	let hero = $derived(
		data.topRated.find((feature) => feature.item.backdrop)?.item ??
			data.popularThisWeek?.find((item) => item.backdrop)
	);
	let heroUrl = $derived(
		hero &&
			resolve('/[kind]/[id]', {
				kind: toMediaRouteKind(hero.creativeWorkType),
				id: `${hero.tmdbId}-${slugify(hero.title)}`
			})
	);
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
	<section
		class={[
			'relative isolate flex items-end overflow-hidden',
			hero?.backdrop ? 'min-h-[60svh] lg:min-h-[75svh]' : 'pt-[14vh]'
		]}
	>
		{#if hero?.backdrop}
			<picture class="contents">
				<source media="(min-width: 1024px)" srcset={backdropUrl(hero.backdrop, 'original')} />
				<img
					src={backdropUrl(hero.backdrop, 'w1280')}
					alt=""
					class="absolute inset-0 -z-10 size-full object-cover object-center"
					fetchpriority="high"
				/>
			</picture>
			<span class="absolute inset-0 -z-10 bg-black/25" aria-hidden="true"></span>
			<span
				class="absolute inset-x-0 bottom-0 -z-10 h-4/5 bg-linear-to-t from-base-950 via-base-950/70 to-transparent"
				aria-hidden="true"
			></span>
		{/if}

		<Container class="w-full px-4 pb-10 sm:pb-14">
			<h1 class="text-3xl font-bold tracking-tight text-white drop-shadow-lg sm:text-5xl">
				Log, rate and review what you watch.
			</h1>
			<p class="mt-3 max-w-xl text-base text-base-200 drop-shadow sm:text-lg">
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

		{#if hero && heroUrl && hero.backdrop}
			<a
				href={heroUrl}
				class="absolute right-3 bottom-3 text-xs text-base-400 drop-shadow hover:text-white sm:right-4"
			>
				{hero.title}
			</a>
		{/if}
	</section>

	<Container class="px-4">
		{#if popular.length > 0}
			<MediaCollection title="Popular this week" items={popular} class="mt-10" />
		{/if}

		<section
			class={`mt-12 text-sm text-white ${popular.length > 0 ? 'border-t border-white/10 pt-8' : ''}`}
		>
			<h2 class="text-lg font-semibold tracking-tight">Recent reviews</h2>

			{#if reviews.length > 0}
				<div class="mt-4 flex flex-col gap-4">
					{#each reviews as review (review.uri)}
						<Review {review} class="px-0 sm:px-0" />
					{/each}
				</div>

				{#if cursor}
					<div class="mt-6 flex items-center gap-3 text-xs text-base-400" aria-live="polite">
						<Button variant="secondary" size="sm" {loading} onclick={loadMore}>More reviews</Button>
						{#if loadError}<span>{loadError}</span>{/if}
					</div>
				{/if}
			{:else}
				<p class="mt-4 text-base-400">No reviews right now.</p>
			{/if}
		</section>
	</Container>
</main>
