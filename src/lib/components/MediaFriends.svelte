<script lang="ts">
	import { handleLabel } from '@atmo-dev/kit/watch-data';
	import { resolve } from '$app/paths';
	import { isCanonicalResourceUri, parseCanonicalResourceUri } from '@atcute/lexicons';
	import type { MediaFriend } from '$lib/media-friends.server';
	import Avatar from './Avatar.svelte';
	import HorizontalScroller from './HorizontalScroller.svelte';
	import { Rating } from '@atmo-dev/kit/watch';

	let { friends }: { friends: MediaFriend[] } = $props();

	function nameOf(friend: MediaFriend) {
		return friend.author.displayName || handleLabel(friend.author.handle);
	}

	// A written review opens the review; otherwise the friend's profile.
	function hrefOf(friend: MediaFriend) {
		if (friend.reviewUri && isCanonicalResourceUri(friend.reviewUri)) {
			const { collection, rkey } = parseCanonicalResourceUri(friend.reviewUri);
			if (collection === 'social.popfeed.feed.review') {
				return resolve('/profile/[actor]/review/[rkey]', { actor: friend.author.did, rkey });
			}
		}
		return resolve('/profile/[actor]', { actor: friend.author.did });
	}
</script>

{#if friends.length > 0}
	<section class="mt-10 border-t border-white/10 pt-6 text-sm text-white" aria-labelledby="friends">
		<h2 id="friends" class="text-lg font-semibold tracking-tight">Friends</h2>
		<HorizontalScroller class="mt-4 gap-4 pb-2" label="Friends who watched this">
			{#each friends as friend (friend.author.did)}
				{@const name = nameOf(friend)}
				<a
					href={hrefOf(friend)}
					class="flex w-14 shrink-0 snap-start flex-col items-center gap-1.5 transition-opacity hover:opacity-75"
					title={name}
					aria-label={`${name}: ${friend.rating ? `${friend.rating / 2} out of 5 stars` : 'watched'}${friend.reviewUri ? ', with a review' : ''}`}
				>
					<Avatar src={friend.author.avatarUrl} alt={name} class="size-11" />
					{#if friend.rating}
						<Rating rating={friend.rating} size="size-2.5" />
					{:else}
						<span class="text-xs leading-3 text-base-400"
							>{friend.reviewUri ? 'reviewed' : 'watched'}</span
						>
					{/if}
				</a>
			{/each}
		</HorizontalScroller>
	</section>
{/if}
