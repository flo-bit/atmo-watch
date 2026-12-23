<script lang="ts">
	import { handleLabel, mediaKey } from '@atmo-dev/kit/watch-data';
	import { resolve } from '$app/paths';
	import { Button, Icon, UserProfile } from '@atmo-dev/kit';
	import { preferredClient } from '$lib/atproto/preferred-client.svelte';
	import { ExternalLink } from '@sketchyicons/svelte';
	import Container from '$lib/components/Container.svelte';
	import DefaultOpenGraphImage from '$lib/components/DefaultOpenGraphImage.svelte';
	import FavoriteFilms from '$lib/components/FavoriteFilms.svelte';
	import { ListCard, PosterCard, Rating } from '@atmo-dev/kit/watch';
	import ReviewCard from '$lib/components/ReviewCard.svelte';
	import ReportMenu from '$lib/reporting/ReportMenu.svelte';
	import { links, likes } from '$lib/watch-cards';
	import PosterActions from '$lib/components/PosterActions.svelte';
	import { loginDialog } from '$lib/login.svelte';
	import ProfileCoverPicker from '$lib/components/ProfileCoverPicker.svelte';
	import type { ProfileFilmSort, ProfileTab } from '$lib/profile';
	import MixedReviews from '$lib/components/sky/MixedReviews.svelte';
	import type { ReviewFeedPage } from '$lib/types';
	import { horizontalWheel } from '$lib/horizontal-wheel';
	import { cn } from '$lib/utils';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const tabs: Array<{ value: ProfileTab | 'diary'; label: string }> = [
		{ value: 'films', label: 'Watched' },
		{ value: 'diary', label: 'Diary' },
		{ value: 'reviews', label: 'Reviews' },
		{ value: 'watchlist', label: 'Watchlist' },
		{ value: 'liked', label: 'Liked' },
		{ value: 'lists', label: 'Lists' }
	];
	const sorts: Array<{ value: ProfileFilmSort; label: string }> = [
		{ value: 'date', label: 'Date watched' },
		{ value: 'rating', label: 'Rating' },
		{ value: 'year', label: 'Release year' }
	];
	const linkClass =
		'transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400';

	let profilePath = $derived(resolve('/profile/[actor]', { actor: data.profile.handle }));
	let diaryPath = $derived(resolve('/profile/[actor]/diary', { actor: data.profile.handle }));
	const importPath = resolve('/import');
	let coverOpen = $state(false);
	let isEmpty = $derived(data.stats?.watched === 0 && data.lists.length === 0);

	function tabUrl(tab: ProfileTab | 'diary') {
		if (tab === 'diary') return diaryPath;
		return tab === 'films' ? profilePath : `${profilePath}?tab=${tab}`;
	}

	function pageUrl(params: { sort?: ProfileFilmSort; page?: number }) {
		// Only used to build a link, never as reactive state.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		const query = new URLSearchParams();
		if (data.tab !== 'films') query.set('tab', data.tab);
		const sort = params.sort ?? data.sort;
		if (data.tab === 'films' && sort !== 'date') query.set('sort', sort);
		if (params.page && params.page > 1) query.set('page', String(params.page));
		const search = query.toString();
		return search ? `${profilePath}?${search}` : profilePath;
	}

	function formatCount(value: number) {
		return value.toLocaleString('en');
	}

	// Reviews load more in the browser; both reset when the server data changes.
	let reviews = $derived(data.reviews?.reviews ?? []);
	let reviewCursor = $derived(data.reviews?.cursor ?? null);
	let loadingMore = $state(false);
	let loadError = $state('');

	async function loadMoreReviews() {
		if (!reviewCursor || loadingMore) return;
		const requestedCursor = reviewCursor;
		loadingMore = true;
		loadError = '';
		try {
			const query = new URLSearchParams({
				actor: data.profile.did,
				cursor: requestedCursor,
				written: '1'
			});
			const response = await fetch(`${resolve('/api/reviews/profile')}?${query}`);
			if (!response.ok) throw new Error('Could not load more reviews.');
			const next = (await response.json()) as ReviewFeedPage;
			const loaded = new Set(reviews.map((review) => review.uri));
			reviews = [...reviews, ...next.reviews.filter((review) => !loaded.has(review.uri))];
			reviewCursor = next.cursor === requestedCursor ? null : next.cursor;
		} catch (cause) {
			loadError = cause instanceof Error ? cause.message : 'Could not load more reviews.';
		} finally {
			loadingMore = false;
		}
	}
</script>

<svelte:head>
	<title>{handleLabel(data.profile.handle)} | atmo.watch</title>
	<meta
		name="description"
		content={`Movie and TV reviews and lists by ${handleLabel(data.profile.handle)}.`}
	/>
</svelte:head>

<DefaultOpenGraphImage />

<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved profile paths plus query strings -->
{#snippet pager(hasMore: boolean)}
	{#if data.page > 1 || hasMore}
		<nav class="mt-10 flex items-center justify-center gap-5 text-sm" aria-label="Pages">
			{#if data.page > 1}
				<a
					href={pageUrl({ page: data.page - 1 })}
					class={cn('text-base-400 hover:text-white', linkClass)}
				>
					previous
				</a>
			{/if}
			<span class="text-xs text-base-500">page {data.page}</span>
			{#if hasMore}
				<a
					href={pageUrl({ page: data.page + 1 })}
					class={cn('text-base-400 hover:text-white', linkClass)}
				>
					next
				</a>
			{/if}
		</nav>
	{/if}
{/snippet}

<main class="min-h-dvh bg-base-950 pb-12 text-base-50">
	<Container class="px-4 pt-4 sm:pt-6">
		<div class="mx-auto max-w-3xl">
			<div class="profile-heading relative">
				<UserProfile
					socialClient={preferredClient.current}
					class="not-prose pb-2"
					metrics={[]}
					profile={{
						did: data.profile.did,
						// An account without a working handle shows its shortened DID as the name.
						handle: data.profile.handle === data.profile.did ? undefined : data.profile.handle,
						displayName: data.profile.displayName || handleLabel(data.profile.handle),
						avatar: data.profile.avatarUrl,
						banner: data.profile.bannerUrl
					}}
				>
					{#snippet actions()}
						<!-- Keep Kit's external link, including its accessible name and navigation. -->
						<span
							class="pointer-events-none absolute grid size-9 place-items-center text-base-300"
							aria-hidden="true"><Icon img={ExternalLink} size={17} /></span
						>
						{#if data.isOwnProfile && !data.profile.bannerUrl}
							<Button size="sm" variant="secondary" onclick={() => (coverOpen = true)}>
								Add cover
							</Button>
						{/if}
					{/snippet}
				</UserProfile>
				{#if data.isOwnProfile && data.profile.bannerUrl}
					<button
						type="button"
						onclick={() => (coverOpen = true)}
						class={cn(
							'absolute top-2 right-2 rounded-full bg-black/60 px-2.5 py-1 text-xs font-semibold text-white backdrop-blur-sm hover:bg-black/80',
							linkClass
						)}
					>
						Change cover
					</button>
				{/if}
			</div>
			{#if data.isOwnProfile}
				<ProfileCoverPicker
					bind:open={coverOpen}
					did={data.did}
					canReset={data.profile.customBanner}
				/>
			{/if}

			{#if data.stats && !isEmpty}
				<p class="text-sm text-base-400">
					<span class="font-semibold text-base-100">{formatCount(data.stats.watched)}</span>
					watched
					<span aria-hidden="true" class="mx-1.5 text-base-700">·</span>
					<span class="font-semibold text-base-100">{formatCount(data.stats.watchedThisYear)}</span>
					this year
					<span aria-hidden="true" class="mx-1.5 text-base-700">·</span>
					<span class="font-semibold text-base-100">{formatCount(data.stats.lists)}</span>
					{data.stats.lists === 1 ? 'list' : 'lists'}
				</p>
			{/if}

			{#if data.isOwnProfile && isEmpty}
				<div class="mt-6 rounded-lg border border-base-800 px-4 py-5 text-sm">
					<p class="text-base-300">Coming from Letterboxd? Bring your films, ratings and lists.</p>
					<a
						href={importPath}
						class={cn(
							'mt-3 inline-flex h-8 items-center rounded-full bg-accent-400 px-3 text-xs font-semibold text-base-950 hover:bg-accent-300',
							linkClass
						)}
					>
						Import from Letterboxd
					</a>
				</div>
			{/if}

			<FavoriteFilms favorites={data.favorites} editable={data.isOwnProfile} did={data.did} />

			<!-- The line is an inset shadow, not a border, so the tabs' underline can cover it
			without overflowing: overflow-x-auto also scrolls vertically. -->
			<nav
				aria-label="Profile sections"
				class="-mx-4 mt-4 flex gap-5 overflow-x-auto px-4 text-sm shadow-[inset_0_-1px_0_rgb(255_255_255/0.1)] sm:mx-0 sm:px-0"
				{@attach horizontalWheel}
			>
				{#each tabs as tab (tab.value)}
					<a
						href={tabUrl(tab.value)}
						aria-current={tab.value === data.tab ? 'page' : undefined}
						data-sveltekit-noscroll
						class={cn(
							'shrink-0 border-b-2 py-2.5',
							linkClass,
							tab.value === data.tab
								? 'border-accent-400 font-semibold text-white'
								: 'border-transparent text-base-400 hover:text-white'
						)}
					>
						{tab.label}
					</a>
				{/each}
			</nav>

			{#if data.tab === 'films'}
				{#if data.films && (data.films.films.length > 0 || data.page > 1)}
					<div class="mt-4 flex items-center justify-end gap-3 text-xs text-base-500">
						<span>Sort by</span>
						{#each sorts as option (option.value)}
							<a
								href={pageUrl({ sort: option.value })}
								aria-current={option.value === data.sort ? 'true' : undefined}
								data-sveltekit-noscroll
								class={cn(
									linkClass,
									option.value === data.sort ? 'font-semibold text-white' : 'hover:text-white'
								)}
							>
								{option.label}
							</a>
						{/each}
					</div>
					<div class="mt-4 grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-5 sm:gap-x-4">
						{#each data.films.films as film (mediaKey(film))}
							<div>
								<PosterCard item={film} showTitle={false} {links}>
									{#snippet actions(card, item)}
										<PosterActions {item} overlayClass="aspect-2/3">{@render card()}</PosterActions>
									{/snippet}
								</PosterCard>
								{#if film.rating}
									<div class="mt-1.5 flex justify-center">
										<Rating rating={film.rating} size="size-3" />
									</div>
								{/if}
							</div>
						{/each}
					</div>
					{@render pager(data.films.hasMore)}
				{:else if data.films}
					<p class="mt-6 text-sm text-base-400">Nothing watched yet.</p>
				{:else}
					<p class="mt-6 text-sm text-red-300">Could not load watched titles.</p>
				{/if}
			{:else if data.tab === 'reviews'}
				{#if data.bluesky}
					{#key data.profile.did}<MixedReviews
							viewer={data.did}
							actor={data.profile.did}
							native={reviews}
							more={!!reviewCursor}
							loadMore={loadMoreReviews}
							nativeError={!data.reviews || !!loadError}
						/>{/key}
				{:else if reviews.length > 0}
					<div class="mt-6 flex flex-col gap-4 text-sm text-white">
						{#each reviews as review (review.uri)}
							<ReviewCard
								{review}
								viewerDid={data.did}
								class="px-0 sm:px-0 [&_header_a:has(>[role=img])]:hidden"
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
					{#if reviewCursor || loadError}
						<div class="mt-8 flex items-center gap-3">
							{#if reviewCursor}
								<Button
									variant="secondary"
									size="sm"
									aria-label="Show more reviews"
									onclick={loadMoreReviews}
									loading={loadingMore}>Show more</Button
								>
							{/if}
							{#if loadError}
								<span class="text-xs text-red-300" role="status">{loadError}</span>
							{/if}
						</div>
					{/if}
				{:else if data.reviews}
					<p class="mt-6 text-sm text-base-400">No reviews yet.</p>
				{:else}
					<p class="mt-6 text-sm text-red-300">Could not load reviews.</p>
				{/if}
			{:else if data.tab === 'watchlist'}
				{#if data.watchlist && (data.watchlist.items.length > 0 || data.page > 1)}
					<div class="mt-6 grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-5 sm:gap-x-4">
						{#each data.watchlist.items as item (mediaKey(item))}
							<PosterCard {item} showTitle={false} {links}>
								{#snippet actions(card, item)}
									<PosterActions {item} overlayClass="aspect-2/3">{@render card()}</PosterActions>
								{/snippet}
							</PosterCard>
						{/each}
					</div>
					{@render pager(data.watchlist.hasMore)}
				{:else if data.watchlist}
					<p class="mt-6 text-sm text-base-400">Nothing on the watchlist yet.</p>
				{:else}
					<p class="mt-6 text-sm text-red-300">Could not load the watchlist.</p>
				{/if}
			{:else if data.tab === 'liked'}
				{#if data.liked && (data.liked.items.length > 0 || data.page > 1)}
					<div class="mt-6 grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-5 sm:gap-x-4">
						{#each data.liked.items as item (mediaKey(item))}
							<PosterCard {item} showTitle={false} {links}>
								{#snippet actions(card, item)}
									<PosterActions {item} overlayClass="aspect-2/3">{@render card()}</PosterActions>
								{/snippet}
							</PosterCard>
						{/each}
					</div>
					{@render pager(data.liked.hasMore)}
				{:else if data.liked}
					<p class="mt-6 text-sm text-base-400">No liked films yet.</p>
				{:else}
					<p class="mt-6 text-sm text-red-300">Could not load liked films.</p>
				{/if}
			{:else if data.tab === 'lists'}
				{#if data.lists.length > 0}
					<div class="mt-6 grid grid-cols-1 gap-x-4 gap-y-7 sm:grid-cols-2">
						{#each data.lists as list (list.uri)}
							<div class="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-1">
								<ListCard {list} {links} />
								<ReportMenu content={list} />
							</div>
						{/each}
					</div>
				{:else}
					<p class="mt-6 text-sm text-base-400">No lists yet.</p>
				{/if}
			{/if}

			{#if data.isOwnProfile && !isEmpty}
				<p class="mt-12 text-xs text-base-500">
					<a href={importPath} class={cn('hover:text-white', linkClass)}>Import from Letterboxd</a>
				</p>
			{/if}
		</div>
	</Container>
</main>

<style>
	.profile-heading :global([data-slot='profile-banner']) {
		aspect-ratio: 5 / 1;
		min-height: 6rem;
	}
	.profile-heading :global([role='img']) {
		width: 4rem;
		height: 4rem;
		color: var(--base-400);
		background: var(--base-900);
	}
	.profile-heading :global([data-slot='profile-banner'] + div > [role='img']) {
		margin-top: -2rem;
	}
	.profile-heading :global(section > div:has(> h1)) {
		margin-top: 0.5rem;
	}
	.profile-heading :global(h1) {
		font-size: 1.5rem;
		line-height: 1.25;
	}
	.profile-heading :global(div:has(> a[data-variant])) {
		position: relative;
		padding-top: 0.25rem;
	}
	.profile-heading :global(a[data-variant]) {
		width: 2.25rem;
		height: 2.25rem;
		padding: 0;
		font-size: 0;
	}
</style>
