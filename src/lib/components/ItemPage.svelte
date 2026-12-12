<script lang="ts">
	import {
		backdropUrl,
		handleLabel,
		posterUrl,
		type ReviewCardModel,
		slugify,
		toMediaRouteKind
	} from '@atmo-dev/kit/watch-data';
	import { resolve } from '$app/paths';
	import { Modal, Icon } from '@atmo-dev/kit';
	import { Plus, ChevronDown } from '@sketchyicons/svelte';
	import { tick, untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { rowImages } from '$lib/row-images';
	import CastPortrait from './CastPortrait.svelte';
	import BackdropGallery from './BackdropGallery.svelte';
	import Container from './Container.svelte';
	import HorizontalScroller from './HorizontalScroller.svelte';
	import { PosterCard, PosterGrid, ReviewCard } from '@atmo-dev/kit/watch';
	import { links, likes } from '$lib/watch-cards';
	import PosterActions from './PosterActions.svelte';
	import MediaActions from './MediaActions.svelte';
	import MediaFriends from './MediaFriends.svelte';
	import MediaHero from './MediaHero.svelte';
	import MediaRatings from './MediaRatings.svelte';
	import TvScheduleCard from './TvScheduleCard.svelte';
	import TvSeasons from './TvSeasons.svelte';
	import VideoGallery from './VideoGallery.svelte';
	import { loadMediaListState, type MediaListState } from '$lib/list-write.remote';
	import { loginDialog } from '$lib/login.svelte';
	import { mixSearch } from '$lib/mix';
	import { posterStates } from '$lib/poster-state.svelte';
	import { videoDialog } from '$lib/video.svelte';
	import { viewerError } from '$lib/viewer';
	import type { MediaFriends as MediaFriendsData } from '$lib/media-friends.server';
	import type { MediaRatingSummary } from '$lib/reviews.server';
	import type { getStreamingMediaPage } from '$lib/tmdb.server';
	import type { ReviewFeedPage } from '$lib/types';

	type ItemPageData = Awaited<ReturnType<typeof getStreamingMediaPage>> & {
		did: string | null;
		reviews: ReviewCardModel[];
		reviewCursor: string | null;
		ratingSummary: MediaRatingSummary;
		/** Per viewer; streams in after the page. */
		friends: Promise<MediaFriendsData> | null;
		hasCommunityContent: boolean | null;
		canonicalUrl: string;
		today: string;
	};

	function startVideoSubmission() {
		if (!data.did) {
			loginDialog.show();
			return;
		}

		videoDialog.show(data.item);
	}

	function formatRuntime(runtime: number | null) {
		if (!runtime) return null;

		const hours = Math.floor(runtime / 60);
		const minutes = runtime % 60;
		if (!hours) return `${minutes}m`;
		return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
	}

	let { data }: { data: ItemPageData } = $props();
	let canonicalUrl = $derived(data.canonicalUrl);
	let ogImageUrl = $derived(
		`${canonicalUrl.replace(/\/$/, '')}/og.jpg?v=${encodeURIComponent(data.artworkRevision ?? '5')}`
	);
	let tmdbUrl = $derived(
		`https://www.themoviedb.org/${data.item.creativeWorkType === 'tv_show' ? 'tv' : 'movie'}/${data.item.tmdbId}`
	);
	let videosPageUrl = $derived(
		resolve('/[kind]/[id]/videos', {
			kind: toMediaRouteKind(data.item.creativeWorkType),
			id: `${data.item.tmdbId}-${slugify(data.item.title)}`
		})
	);
	let hasArtwork = $derived(Boolean(data.item.backdrop || data.item.poster));
	// Height of the corner panel, so a title without artwork reserves only what it needs.
	let releaseYear = $derived(data.item.releaseDate?.slice(0, 4) || null);
	let seasonLabel = $derived(
		data.item.numberOfSeasons
			? `${data.item.numberOfSeasons} ${data.item.numberOfSeasons === 1 ? 'season' : 'seasons'}`
			: null
	);
	let mediaFacts = $derived(
		[
			releaseYear,
			formatRuntime(data.item.runtime),
			data.item.creativeWorkType === 'tv_show' ? seasonLabel : null,
			data.item.genres.slice(0, 3).join(', ') || null
		].filter((fact): fact is string => fact !== null)
	);
	let creditLabel = $derived(data.mainCrewRole === 'director' ? 'Directed by' : 'Created by');
	let friendsData = $state<MediaFriendsData | null>(null);
	let reviewsSection = $state<HTMLElement | null>(null);
	// Friends' written reviews come first, then the popular and newest ones.
	let orderedReviews = $derived.by(() => {
		const friendReviews = friendsData?.reviews ?? [];
		const friendUris = new Set(friendReviews.map((review) => review.uri));
		return [...friendReviews, ...reviews.filter((review) => !friendUris.has(review.uri))];
	});
	// These are local snapshots because subsequent review pages are appended in the browser.
	// svelte-ignore state_referenced_locally
	let reviews = $state([...data.reviews]);
	// svelte-ignore state_referenced_locally
	let reviewCursor = $state<string | null>(data.reviewCursor);
	let reviewsLoading = $state(false);
	let reviewsError = $state('');
	let loadedReviewPages = $state(false);
	let listState = $state<MediaListState | null>(null);
	let listStateLoading = $state(false);
	let listStateError = $state('');
	let listStateRequest = 0;
	// svelte-ignore state_referenced_locally
	let activeMediaKey = $state(`${data.did}:${data.item.creativeWorkType}:${data.item.tmdbId}`);
	let showAllReviews = $state(false);
	let selectedReview = $state<ReviewCardModel | null>(null);
	let reviewPopupOpen = $state(false);
	let showAllRecommendations = $state(false);
	let showAllCast = $state(false);
	const narrow = new MediaQuery('(width < 64rem)');
	const castImages = rowImages(5);
	const similarImages = rowImages();
	let shownCast = $derived(showAllCast || narrow.current ? data.cast : data.cast.slice(0, 5));
	let writtenReviews = $derived(orderedReviews.filter((review) => review.text.trim()));
	let displayedReviews = $derived(showAllReviews ? writtenReviews : writtenReviews.slice(0, 3));
	let desktopRecommendations = $derived(
		showAllRecommendations ? data.recommendations : data.recommendations.slice(0, 5)
	);
	/** The panel's state, shared with this title's posters elsewhere. */
	function setListState(state: MediaListState) {
		listState = state;
		posterStates.set(data.item, state);
	}

	async function refreshListState(authoritative = false) {
		if (!data.did) {
			listState = null;
			listStateLoading = false;
			listStateError = '';
			return;
		}

		const requestId = ++listStateRequest;
		listStateLoading = true;
		listStateError = '';
		try {
			const state = await loadMediaListState({
				creativeWorkType: data.item.creativeWorkType,
				tmdbId: data.item.tmdbId,
				authoritative
			});
			if (requestId === listStateRequest) setListState(state);
		} catch (cause) {
			if (requestId === listStateRequest) {
				if (authoritative) listState = null;
				listStateError = viewerError(cause, 'Could not load your lists.');
			}
		} finally {
			if (requestId === listStateRequest) listStateLoading = false;
		}
	}

	async function loadMoreReviews() {
		if (!reviewCursor || reviewsLoading) return;

		const requestedCursor = reviewCursor;
		reviewsLoading = true;
		reviewsError = '';
		try {
			const query = new URLSearchParams({
				tmdbId: String(data.item.tmdbId),
				type: data.item.creativeWorkType,
				cursor: requestedCursor
			});
			const response = await fetch(`${resolve('/api/reviews/media')}?${query}`);
			if (!response.ok) throw new Error('Could not load more reviews.');

			const page = (await response.json()) as ReviewFeedPage;
			const loadedUris = new Set(reviews.map((review) => review.uri));
			reviews = [...reviews, ...page.reviews.filter((review) => !loadedUris.has(review.uri))];
			reviewCursor = page.cursor === requestedCursor ? null : page.cursor;
			loadedReviewPages = true;
			showAllReviews = true;
		} catch (cause) {
			reviewsError = cause instanceof Error ? cause.message : 'Could not load more reviews.';
		} finally {
			reviewsLoading = false;
		}
	}

	async function revealOrLoadReviews() {
		if (!showAllReviews) {
			showAllReviews = true;
			if (writtenReviews.length > 3) return;
		}
		await loadMoreReviews();
	}

	function showFullReview(review: ReviewCardModel) {
		selectedReview = review;
		reviewPopupOpen = true;
	}

	function handleReviewPopupOpenChange(open: boolean) {
		reviewPopupOpen = open;
		if (!open) selectedReview = null;
	}

	$effect(() => {
		const pending = data.friends;
		friendsData = null;
		let current = true;
		void pending?.then(async (friends) => {
			if (!current) return;
			// Scroll snapping would keep the old first review in view when friends'
			// reviews are inserted before it; stay at the start instead.
			const scroller = reviewsSection?.querySelector('[aria-label="Reviews"]');
			const atStart = !scroller || scroller.scrollLeft === 0;
			friendsData = friends;
			if (atStart && friends.reviews.length) {
				await tick();
				reviewsSection?.querySelector('[aria-label="Reviews"]')?.scrollTo({ left: 0 });
			}
		});
		return () => {
			current = false;
		};
	});

	$effect(() => {
		const nextMediaKey = `${data.did}:${data.item.creativeWorkType}:${data.item.tmdbId}`;
		const did = data.did;
		const serverReviews = data.reviews;
		const serverCursor = data.reviewCursor;
		if (nextMediaKey !== activeMediaKey) {
			activeMediaKey = nextMediaKey;
			listState = null;
			reviews = [...serverReviews];
			reviewCursor = serverCursor;
			loadedReviewPages = false;
			reviewsError = '';
			showAllReviews = false;
			reviewPopupOpen = false;
			selectedReview = null;
			showAllRecommendations = false;
			showAllCast = false;
		} else {
			const currentReviews = untrack(() => reviews);
			const refreshedUris = new Set(serverReviews.map((review) => review.uri));
			reviews = [
				...serverReviews,
				...currentReviews.filter((review) => !refreshedUris.has(review.uri))
			];
			if (!untrack(() => loadedReviewPages)) reviewCursor = serverCursor;
		}

		if (!did) {
			listStateRequest++;
			listState = null;
			listStateLoading = false;
			listStateError = '';
			return;
		}
		void untrack(refreshListState);
	});
</script>

<svelte:head>
	<title>{data.item.title} | atmo.watch</title>
	<meta name="description" content={`Rate and review "${data.item.title}" on atmo.watch`} />
	<link rel="canonical" href={canonicalUrl} />
	{#if data.hasCommunityContent === false}
		<meta name="robots" content="noindex, nofollow" />
	{/if}

	<meta property="og:url" content={canonicalUrl} />
	<meta property="og:type" content="website" />
	<meta property="og:title" content={`${data.item.title} | atmo.watch`} />
	<meta property="og:description" content={`Rate and review "${data.item.title}" on atmo.watch`} />
	<meta property="og:image" content={ogImageUrl} />

	<meta name="twitter:card" content="summary_large_image" />
	<meta property="twitter:domain" content="atmo.watch" />
	<meta property="twitter:url" content={canonicalUrl} />
	<meta name="twitter:title" content={`${data.item.title} | atmo.watch`} />
	<meta name="twitter:description" content={`Rate and review "${data.item.title}" on atmo.watch`} />
	<meta name="twitter:image" content={ogImageUrl} />
</svelte:head>

<main class="relative isolate min-h-dvh overflow-hidden bg-base-950 text-white">
	{#if data.item.backdrop}
		<img
			src={backdropUrl(data.item.backdrop, 'w300')}
			loading="lazy"
			alt=""
			class="pointer-events-none fixed inset-0 z-0 hidden size-full scale-110 object-cover object-center blur-3xl lg:block"
		/>
	{:else if data.item.poster}
		<img
			loading="lazy"
			src={posterUrl(data.item.poster, 'w342')}
			alt=""
			class="pointer-events-none fixed inset-0 z-0 hidden size-full scale-110 object-cover object-center blur-3xl lg:block"
		/>
	{/if}
	<div class="pointer-events-none fixed inset-0 z-0 hidden bg-black/60 lg:block"></div>

	{#if data.item.poster}
		<img
			src={posterUrl(data.item.poster, 'w342')}
			alt=""
			loading="lazy"
			class="pointer-events-none fixed inset-0 z-0 size-full scale-110 object-cover object-center blur-3xl lg:hidden"
		/>
		<div class="pointer-events-none fixed inset-0 z-0 bg-black/60 lg:hidden"></div>
	{/if}

	<!-- Without artwork there is no backdrop for the corner panel to sit on: keep the
	     centered column clear of it and the section just tall enough to hold it. -->
	<section class="relative isolate z-10 overflow-hidden">
		<MediaHero
			title={data.item.title}
			backdrop={data.item.backdrop}
			fallbackPoster={data.item.poster}
			logo={data.logo}
		>
			<div
				class="mt-4 flex flex-wrap items-center justify-center gap-x-2 gap-y-1.5 text-xs font-medium text-base-200 lg:text-sm"
			>
				{#each mediaFacts as fact, index (fact)}
					{#if index > 0}
						<span class="text-base-500" aria-hidden="true">•</span>
					{/if}
					<span>{fact}</span>
				{/each}
			</div>

			{#if data.mainCrew.length > 0}
				<p class="mt-1.5 text-xs text-base-300 lg:text-sm">
					{creditLabel}
					{#each data.mainCrew.slice(0, 3) as person, index (person.id)}
						{index > 0 ? ', ' : ''}<a
							href={resolve('/cast/[id]', { id: `${person.id}-${slugify(person.name)}` })}
							rel="nofollow"
							class="font-medium text-base-100 hover:text-white">{person.name}</a
						>
					{/each}
				</p>
			{/if}

			<MediaRatings
				class="mt-5 lg:mt-4"
				summary={data.ratingSummary}
				friendsScore={friendsData?.score ?? null}
				friendsCount={friendsData?.ratingCount ?? 0}
				imdbId={data.imdb_id}
				externalRatings={data.externalRatings}
				tmdbScore={data.item.tmdbScore}
				tmdbRatingCount={data.item.tmdbRatingCount}
				{tmdbUrl}
			/>

			{#snippet aside()}
				<aside aria-label="Your activity">
					<MediaActions
						item={data.item}
						did={data.did}
						trailerUrl={data.trailer_url}
						solid={!hasArtwork}
						state={listState}
						loading={listStateLoading}
						stateError={listStateError}
						onStateChange={setListState}
						onRefresh={refreshListState}
					/>
				</aside>
			{/snippet}
		</MediaHero>

		{#if data.item.overview}
			<div class="mx-auto hidden w-full max-w-4xl px-8 lg:block">
				<p class="mx-auto mt-6 max-w-3xl text-sm leading-6 text-base-100">{data.item.overview}</p>
			</div>
		{/if}
	</section>

	<Container class="relative z-10 pb-12">
		<div class="px-4">
			{#if data.item.overview}
				<section aria-label="Overview" class="pt-6 text-sm text-white lg:hidden">
					<p class="leading-6 text-base-200 sm:text-base sm:leading-7">{data.item.overview}</p>
				</section>
			{/if}

			{#if data.item.creativeWorkType === 'tv_show' && data.nextEpisode?.airDate}
				<TvScheduleCard item={data.item} nextEpisode={data.nextEpisode} today={data.today} />
			{/if}

			{#if data.item.creativeWorkType === 'tv_show'}
				<TvSeasons
					item={data.item}
					seasons={data.seasons}
					nextEpisode={data.nextEpisode}
					today={data.today}
				/>
			{/if}

			<MediaFriends friends={friendsData?.friends ?? []} />

			{#if writtenReviews.length > 0 || reviewCursor}
				<section
					bind:this={reviewsSection}
					class="mt-10 border-t border-white/10 pt-6 text-sm text-white"
				>
					<h2 class="text-lg font-semibold tracking-tight">Reviews</h2>
					{#if writtenReviews.length > 0}
						<HorizontalScroller class="mt-4 items-stretch gap-3 pb-3 lg:hidden" label="Reviews">
							{#each writtenReviews as review (review.uri)}
								<ReviewCard
									{review}
									viewerDid={data.did}
									showItem={false}
									compact={true}
									onopen={() => showFullReview(review)}
									class="w-[82vw] max-w-sm shrink-0 snap-start rounded-xl border border-white/10 bg-black/25 backdrop-blur-xl"
									{links}
									{likes}
									onsignin={loginDialog.show}
								/>
							{/each}
						</HorizontalScroller>
					{/if}
					<div class="mt-4 hidden grid-cols-3 items-stretch gap-3 lg:grid">
						{#each displayedReviews as review (review.uri)}
							<ReviewCard
								{review}
								viewerDid={data.did}
								showItem={false}
								compact={true}
								onopen={() => showFullReview(review)}
								class="rounded-xl border border-white/10 bg-black/25 backdrop-blur-xl"
								{links}
								{likes}
								onsignin={loginDialog.show}
							/>
						{/each}
					</div>

					{#if reviewCursor}
						<button
							type="button"
							onclick={loadMoreReviews}
							disabled={reviewsLoading}
							class="mt-4 inline-flex h-8 items-center rounded-full border border-white/15 bg-white/[0.07] px-3 text-xs font-semibold text-white transition-colors hover:bg-white/[0.12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70 disabled:cursor-wait disabled:opacity-60 lg:hidden"
						>
							{reviewsLoading ? 'loading…' : 'load more reviews'}
						</button>
					{/if}

					{#if (!showAllReviews && writtenReviews.length > 3) || reviewCursor}
						<button
							type="button"
							onclick={revealOrLoadReviews}
							disabled={reviewsLoading}
							class="mt-5 hidden h-8 items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.07] px-3 text-xs font-semibold text-white transition-colors hover:bg-white/[0.12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70 disabled:cursor-wait disabled:opacity-60 lg:inline-flex"
						>
							{reviewsLoading
								? 'loading…'
								: !showAllReviews && writtenReviews.length > 3
									? 'see more reviews'
									: 'load more reviews'}
							<Icon img={ChevronDown} class="size-3.5" />
						</button>
					{/if}

					{#if reviewsError}
						<p class="mt-3 text-xs text-red-300" role="status">{reviewsError}</p>
					{/if}
				</section>
			{/if}

			<section class="mt-10 border-t border-white/10 pt-6 text-sm text-white">
				<div class="flex items-center justify-between gap-4">
					<h2 class="text-lg font-semibold tracking-tight">Videos</h2>
					<button
						type="button"
						onclick={startVideoSubmission}
						class="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.07] px-3 text-xs font-semibold text-white transition-colors hover:bg-white/[0.12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
					>
						<Icon img={Plus} class="size-3.5" strokeWidth={1.8} aria-hidden="true" />
						submit video
					</button>
				</div>
				{#if data.videos.length > 0}
					<VideoGallery videos={data.videos.slice(0, 3)} title={data.item.title} />
					{#if data.videos.length > 3}
						<a
							href={videosPageUrl}
							rel="nofollow"
							class="mt-5 inline-flex h-8 items-center rounded-full border border-white/15 bg-white/[0.07] px-3 text-xs font-semibold text-white transition-colors hover:bg-white/[0.12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
						>
							see more
						</a>
					{/if}
				{:else}
					<p class="mt-4 text-sm text-base-400">No videos have been added yet.</p>
				{/if}
			</section>

			{#if data.recommendations.length > 0}
				<section class="mt-10 border-t border-white/10 pt-6 text-sm text-white">
					<div class="flex items-baseline justify-between gap-4">
						<h2 class="text-lg font-semibold tracking-tight">Similar</h2>
						<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved path plus a query string -->
						<a
							href={`${resolve('/tools/mix')}${mixSearch([data.item])}`}
							rel="nofollow"
							class="text-xs font-semibold text-accent-400 hover:text-accent-300"
						>
							mix with other titles
						</a>
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
					</div>
					<HorizontalScroller class="mt-4 gap-3 pb-3 lg:hidden" label="Similar titles">
						{#each data.recommendations as item, index (`${item.creativeWorkType}:${item.tmdbId}`)}
							<div class="w-32 shrink-0 snap-start sm:w-36" {@attach similarImages.observe(index)}>
								<PosterCard
									item={similarImages.ready(index) ? item : { ...item, poster: null }}
									nofollow
									{links}
								>
									{#snippet actions(card)}
										<PosterActions {item} overlayClass="aspect-2/3">{@render card()}</PosterActions>
									{/snippet}
								</PosterCard>
							</div>
						{/each}
					</HorizontalScroller>
					<div class="hidden lg:block">
						<PosterGrid items={desktopRecommendations} nofollow {links}>
							{#snippet actions(card, item)}
								<PosterActions {item} overlayClass="aspect-2/3">{@render card()}</PosterActions>
							{/snippet}
						</PosterGrid>
					</div>

					{#if !showAllRecommendations && data.recommendations.length > 5}
						<button
							type="button"
							onclick={() => (showAllRecommendations = true)}
							class="mt-5 hidden h-8 items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.07] px-3 text-xs font-semibold text-white transition-colors hover:bg-white/[0.12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70 lg:inline-flex"
						>
							view more
							<Icon img={ChevronDown} class="size-3.5" />
						</button>
					{/if}
				</section>
			{/if}

			{#if data.cast.length > 0}
				<section class="mt-10 border-t border-white/10 pt-6 text-sm text-white">
					<h2 class="text-lg font-semibold tracking-tight">Cast</h2>
					<HorizontalScroller
						class="mt-4 gap-4 pb-3 lg:grid lg:grid-cols-5 lg:gap-x-4 lg:gap-y-6 lg:overflow-visible lg:pb-0"
						label="Cast"
					>
						{#each shownCast as castMember, index (castMember.creditId)}
							<a
								href={resolve('/cast/[id]', {
									id: `${castMember.id}-${slugify(castMember.name)}`
								})}
								rel="nofollow"
								{@attach castImages.observe(index)}
								class="flex w-24 min-w-0 shrink-0 snap-start flex-col items-center gap-1.5 transition-opacity hover:opacity-75 sm:w-28 lg:w-auto"
							>
								{#if castImages.ready(index)}
									<CastPortrait path={castMember.profile_path} name={castMember.name} />
								{:else}
									<span class="aspect-4/5 w-full rounded-ui bg-base-900"></span>
								{/if}
								<span class="line-clamp-2 text-center text-xs font-medium">{castMember.name}</span>
								<span class="line-clamp-2 text-center text-xs text-base-400"
									>{castMember.character}</span
								>
							</a>
						{/each}
					</HorizontalScroller>

					{#if !showAllCast && data.cast.length > 5}
						<button
							type="button"
							onclick={() => (showAllCast = true)}
							class="mt-5 hidden h-8 items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.07] px-3 text-xs font-semibold text-white transition-colors hover:bg-white/[0.12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70 lg:inline-flex"
						>
							show more
							<Icon img={ChevronDown} class="size-3.5" />
						</button>
					{/if}
				</section>
			{/if}

			{#if data.backdrops.length > 0}
				<section class="mt-10 border-t border-white/10 pt-6 pb-8 text-sm text-white">
					<h2 class="text-lg font-semibold tracking-tight">Backdrops</h2>
					<BackdropGallery images={data.backdrops} title={data.item.title} />
				</section>
			{/if}
		</div>
	</Container>
</main>

{#if selectedReview}
	<Modal
		bind:open={() => reviewPopupOpen, handleReviewPopupOpenChange}
		title={`Full review by ${handleLabel(selectedReview.author.handle)}`}
		class="max-w-lg p-5 sm:p-5 dark:bg-base-950 [&_h2]:text-sm"
	>
		<div class="pr-7">
			<ReviewCard
				review={selectedReview}
				viewerDid={data.did}
				showItem={false}
				revealSpoilers={true}
				{links}
				{likes}
				onsignin={loginDialog.show}
			/>
		</div>
	</Modal>
{/if}
