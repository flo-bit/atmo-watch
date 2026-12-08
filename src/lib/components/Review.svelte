<script lang="ts">
	import { handleLabel } from '$lib/handles';
	import { resolve } from '$app/paths';
	import { isCanonicalResourceUri, parseCanonicalResourceUri } from '@atcute/lexicons';
	import { Icon } from '@atmo-dev/kit';
	import { EyeOff, Heart, MessageCircle, Repeat } from '@sketchyicons/svelte';
	import { formatDateTime, formatRelativeDateTime } from '$lib/dates';
	import { posterUrl } from '$lib/images';
	import { loginDialog } from '$lib/login.svelte';
	import { likeReview, unlikeReview } from '$lib/review-interactions.remote';
	import type { ReviewCardModel } from '$lib/types';
	import { cn, slugify, toMediaRouteKind } from '$lib/utils';
	import Avatar from './Avatar.svelte';
	import PosterActions from './PosterActions.svelte';
	import PosterPlaceholder from './PosterPlaceholder.svelte';
	import Rating from './Rating.svelte';

	let {
		review,
		viewerDid = null,
		showItem = true,
		compact = false,
		revealSpoilers = false,
		onOpen,
		class: className
	}: {
		review: ReviewCardModel;
		viewerDid?: string | null;
		showItem?: boolean;
		compact?: boolean;
		revealSpoilers?: boolean;
		onOpen?: () => void;
		class?: string;
	} = $props();

	let imageUrl = $derived(posterUrl(review.media.poster, 'w342'));
	let itemUrl = $derived(
		resolve('/[kind]/[id]', {
			kind: toMediaRouteKind(review.media.creativeWorkType),
			id: `${review.media.tmdbId}-${slugify(review.media.title)}`
		})
	);
	let handle = $derived(handleLabel(review.author.handle));
	let reviewUrl = $derived.by(() => {
		if (!isCanonicalResourceUri(review.uri)) return undefined;
		const parsed = parseCanonicalResourceUri(review.uri);
		if (parsed.collection !== 'social.popfeed.feed.review') return undefined;
		return resolve('/profile/[actor]/review/[rkey]', {
			actor: review.author.did,
			rkey: parsed.rkey
		});
	});
	let text = $derived(review.text.trim());
	let createdAtLabel = $derived(formatRelativeDateTime(review.createdAt));
	let createdAtTitle = $derived(formatDateTime(review.createdAt));
	let hasSpoilerText = $derived(review.containsSpoilers && Boolean(text));
	let spoilerRevealed = $state(false);
	let spoilerHidden = $derived(hasSpoilerText && !revealSpoilers && !spoilerRevealed);
	let liking = $state(false);
	let interactionError = $state('');
	// These are local snapshots so likes can update optimistically.
	// svelte-ignore state_referenced_locally
	let viewerLikeUri = $state(review.viewerLikeUri ?? null);
	// svelte-ignore state_referenced_locally
	let liked = $state(Boolean(review.viewerLikeUri));
	// svelte-ignore state_referenced_locally
	let likeCount = $state(review.likeCount);

	function openReview(event: MouseEvent) {
		if (!onOpen) return;
		const target = event.target;
		if (target instanceof Element && target.closest('a, button, input, textarea, select')) return;
		onOpen();
	}

	function handleOpenKeydown(event: KeyboardEvent) {
		if (!onOpen || event.target !== event.currentTarget || !['Enter', ' '].includes(event.key)) {
			return;
		}
		event.preventDefault();
		onOpen();
	}

	function handleSpoilerClick() {
		if (onOpen) {
			onOpen();
			return;
		}
		spoilerRevealed = true;
	}

	async function toggleLike() {
		interactionError = '';
		if (!viewerDid) {
			loginDialog.show();
			return;
		}
		if (liking) return;

		const previousLikeUri = viewerLikeUri;
		const wasLiked = liked;
		const previousLikeCount = likeCount;
		liked = !wasLiked;
		likeCount = wasLiked ? Math.max(0, likeCount - 1) : likeCount + 1;
		liking = true;

		try {
			if (wasLiked) {
				if (!previousLikeUri) throw new Error('Could not find your like.');
				await unlikeReview({ reviewUri: review.uri, likeUri: previousLikeUri });
				viewerLikeUri = null;
			} else {
				const result = await likeReview({ reviewUri: review.uri });
				viewerLikeUri = result.uri;
				if (!result.created) likeCount = previousLikeCount;
			}
		} catch (cause) {
			viewerLikeUri = previousLikeUri;
			liked = wasLiked;
			likeCount = previousLikeCount;
			interactionError = cause instanceof Error ? cause.message : 'Could not update like.';
		} finally {
			liking = false;
		}
	}
</script>

<article
	onclick={openReview}
	onkeydown={handleOpenKeydown}
	role={onOpen ? 'button' : undefined}
	aria-label={onOpen ? `Read the full review by ${handle}` : undefined}
	class={cn(
		'flex gap-3 sm:gap-4',
		compact ? 'p-4' : showItem ? 'p-3 sm:p-4' : 'py-3 sm:py-4',
		onOpen &&
			'cursor-pointer transition-colors hover:border-white/20 hover:bg-black/35 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70',
		className
	)}
>
	{#if showItem}
		<!-- A small poster: only "More" on hover, the full sheet on long-press. -->
		<PosterActions item={review.media} variant="more" class="w-16 shrink-0 self-start sm:w-20">
			<a
				href={itemUrl}
				aria-label={review.media.title}
				class="block aspect-2/3 w-full overflow-hidden rounded-md border border-white/10 bg-base-900 transition-opacity hover:opacity-75"
			>
				{#if imageUrl}
					<img
						src={imageUrl}
						alt={`Poster for ${review.media.title}`}
						class="size-full object-cover"
						loading="lazy"
						draggable="false"
					/>
				{:else}
					<PosterPlaceholder
						title={review.media.title}
						year={review.media.year}
						class="p-1 text-[10px] leading-tight"
					/>
				{/if}
			</a>
		</PosterActions>
	{/if}

	<div class={cn('min-w-0 flex-1 py-0.5', compact && 'flex flex-col')}>
		<header class="flex items-start justify-between gap-3">
			<div class="min-w-0">
				{#if showItem}
					<a
						href={itemUrl}
						class="line-clamp-2 font-semibold text-white transition-colors hover:text-accent-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400"
					>
						{review.media.title}
					</a>
				{/if}
				<a
					href={resolve('/profile/[actor]', { actor: review.author.did })}
					class={cn(
						'group flex w-fit max-w-full items-center gap-2 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400',
						showItem ? 'mt-1 text-xs' : 'text-sm'
					)}
				>
					<Avatar src={review.author.avatarUrl} alt="" class={showItem ? 'size-5' : 'size-7'} />
					<span class="min-w-0 truncate">
						{#if review.author.displayName}
							<span class="font-semibold text-white transition-colors group-hover:text-accent-300">
								{review.author.displayName}
							</span>
						{/if}
						<span
							class={cn(
								'transition-colors group-hover:text-accent-300',
								review.author.displayName ? 'ml-1.5 text-base-400' : 'font-semibold text-white'
							)}
						>
							{handle}
						</span>
					</span>
				</a>
				{#if createdAtLabel}
					<span class="mt-1 flex items-center gap-1.5 text-xs text-base-500">
						<time datetime={review.createdAt} title={createdAtTitle ?? undefined}>
							{createdAtLabel}
						</time>
						{#if review.isRevisit}
							<Icon img={Repeat} class="size-3" strokeWidth={1.8} aria-hidden="true" />
							<span class="sr-only">rewatch</span>
						{/if}
					</span>
				{/if}
				{#if compact && text && review.rating > 0}
					<div class="mt-2">
						<Rating rating={review.rating} size="size-4" />
					</div>
				{/if}
			</div>

			{#if text && !compact && review.rating > 0}
				<Rating rating={review.rating} size="size-3.5" />
			{/if}
		</header>

		{#if text}
			<div
				class={cn(
					'relative mt-3',
					spoilerHidden && 'h-20 overflow-hidden rounded-lg bg-base-900/60'
				)}
			>
				<p
					class={cn(
						'text-sm leading-6 break-words whitespace-pre-wrap text-base-100',
						compact && 'line-clamp-6',
						spoilerHidden && 'pointer-events-none line-clamp-4 opacity-35 blur-sm select-none'
					)}
					aria-hidden={spoilerHidden}
				>
					{text}
				</p>

				{#if spoilerHidden}
					<button
						type="button"
						onclick={handleSpoilerClick}
						class="absolute inset-0 flex size-full flex-col items-center justify-center gap-0.5 rounded-lg bg-base-950/65 px-4 text-center backdrop-blur-[2px] transition-colors hover:bg-base-950/55 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400"
					>
						<Icon img={EyeOff} class="size-4 text-base-300" strokeWidth={1.5} aria-hidden="true" />
						<span class="text-xs font-semibold text-white">This review may contain spoilers</span>
						<span class="text-xs text-base-400">
							{onOpen ? 'Click to open review' : 'Click to show review'}
						</span>
					</button>
				{/if}
			</div>

			<div
				class={cn(
					'flex w-fit items-center gap-3 text-xs text-base-500',
					compact ? 'mt-auto pt-3' : 'mt-3'
				)}
			>
				<button
					type="button"
					onclick={toggleLike}
					disabled={liking}
					aria-pressed={liked}
					aria-label={`${liked ? 'Unlike' : 'Like'} this review${likeCount > 0 ? `, ${likeCount} ${likeCount === 1 ? 'like' : 'likes'}` : ''}`}
					class={cn(
						'-m-1.5 inline-flex min-h-7 min-w-7 items-center justify-center gap-1 rounded-md p-1.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-accent-400 disabled:cursor-wait',
						liked ? 'text-accent-400 hover:text-accent-300' : 'hover:text-base-300'
					)}
				>
					<Icon
						img={Heart}
						class="size-3.5 [&_path]:fill-[inherit]"
						fill={liked ? 'currentColor' : 'none'}
						strokeWidth={1.5}
						aria-hidden="true"
					/>
					{#if likeCount > 0}<span>{likeCount}</span>{/if}
				</button>

				<a
					href={reviewUrl}
					aria-label={`${review.commentCount} ${review.commentCount === 1 ? 'comment' : 'comments'} on this review`}
					class="-m-1.5 inline-flex min-h-7 min-w-7 items-center justify-center gap-1 rounded-md p-1.5 transition-colors hover:text-base-300 focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-accent-400"
				>
					<Icon img={MessageCircle} class="size-3.5" strokeWidth={1.5} aria-hidden="true" />
					{#if review.commentCount > 0}<span>{review.commentCount}</span>{/if}
				</a>
			</div>

			{#if interactionError}
				<p class="mt-2 text-xs text-red-300" role="status">{interactionError}</p>
			{/if}
		{:else}
			<div class="mt-4">
				<Rating rating={review.rating} size="size-6" />
			</div>
		{/if}
	</div>
</article>
