<script lang="ts">
	import { handleLabel } from '$lib/handles';
	import { resolve } from '$app/paths';
	import { isCanonicalResourceUri, parseCanonicalResourceUri } from '@atcute/lexicons';
	import { Icon } from '@atmo-dev/kit';
	import { TextAlignStart, Repeat } from '@sketchyicons/svelte';
	import Avatar from '$lib/components/Avatar.svelte';
	import PosterActions from '$lib/components/PosterActions.svelte';
	import PosterPlaceholder from '$lib/components/PosterPlaceholder.svelte';
	import Rating from '$lib/components/Rating.svelte';
	import { posterUrl } from '$lib/images';
	import type { FriendActivity } from '$lib/home-signed-in.server';
	import { slugify, toMediaRouteKind } from '$lib/utils';

	let { entry }: { entry: FriendActivity } = $props();

	let name = $derived(entry.author.displayName || handleLabel(entry.author.handle));
	// A written review opens the review; anything else opens the title.
	let href = $derived.by(() => {
		if (entry.hasText && isCanonicalResourceUri(entry.uri)) {
			const { collection, rkey } = parseCanonicalResourceUri(entry.uri);
			if (collection === 'social.popfeed.feed.review') {
				return resolve('/profile/[actor]/review/[rkey]', { actor: entry.author.did, rkey });
			}
		}
		return resolve('/[kind]/[id]', {
			kind: toMediaRouteKind(entry.media.creativeWorkType),
			id: `${entry.media.tmdbId}-${slugify(entry.media.title)}`
		});
	});
	// Stars say it for a rated log; otherwise a word does.
	let action = $derived.by(() => {
		if (entry.kind === 'liked') return 'liked';
		// "added to watchlist" doesn't fit a poster's width.
		if (entry.kind === 'watchlist') return 'watchlisted';
		if (entry.rating) return '';
		if (entry.kind === 'review' && entry.hasText) return 'reviewed';
		return entry.isRevisit ? 'rewatched' : 'watched';
	});
	let label = $derived(
		[
			entry.kind === 'liked'
				? `${entry.media.title}, liked by ${name}`
				: entry.kind === 'watchlist'
					? `${entry.media.title}, added to ${name}'s watchlist`
					: `${entry.media.title}, ${entry.isRevisit ? 'rewatched' : 'watched'} by ${name}`,
			entry.rating ? `${entry.rating / 2} out of 5 stars` : '',
			entry.hasText ? 'with a review' : ''
		]
			.filter(Boolean)
			.join(', ')
	);
</script>

<PosterActions item={entry.media}>
	<a {href} aria-label={label} class="group block focus-visible:outline-none">
		<div
			class="relative aspect-2/3 overflow-hidden rounded-md border border-base-800 bg-base-900/50 transition-opacity group-hover:opacity-75 group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-accent-400"
		>
			{#if entry.media.poster}
				<img
					src={posterUrl(entry.media.poster, 'w342')}
					alt=""
					class="size-full object-cover"
					loading="lazy"
					draggable="false"
				/>
			{:else}
				<PosterPlaceholder title={entry.media.title} year={entry.media.year} />
			{/if}
		</div>
		<div class="mt-2 flex items-center gap-1.5" aria-hidden="true">
			<Avatar src={entry.author.avatarUrl} alt={name} class="size-5 shrink-0" />
			{#if entry.rating}
				<Rating rating={entry.rating} size="size-3" />
			{:else}
				<span class="min-w-0 truncate text-xs text-base-400">{action}</span>
			{/if}
			{#if entry.isRevisit && entry.rating}
				<Icon img={Repeat} class="size-3 shrink-0 text-base-400" strokeWidth={1.8} />
			{/if}
			{#if entry.hasText && entry.rating}
				<Icon img={TextAlignStart} class="size-3 shrink-0 text-base-400" strokeWidth={1.8} />
			{/if}
		</div>
	</a>
</PosterActions>
