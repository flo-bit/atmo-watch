<script lang="ts">
	import { resolve } from '$app/paths';
	import { slugify } from '@atmo-dev/kit/watch-data';
	import MediaHero from '$lib/components/MediaHero.svelte';
	import Conversation from '$lib/components/sky/Conversation.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	const movie = $derived(
		data.viewer === data.did && data.thread !== 'permission' ? data.thread.review.media : null
	);
	const title = $derived(movie && (data.artwork?.title || movie.title || `Movie ${movie.tmdbId}`));
</script>

<svelte:head><title>{title || 'Bluesky conversation'} | atmo.watch</title></svelte:head>
<main class="min-h-dvh bg-base-950 pb-16 text-base-50">
	{#if movie && title}
		<MediaHero
			{title}
			backdrop={data.artwork?.backdrop}
			fallbackPoster={movie.poster}
			logo={data.artwork?.logo}
			href={resolve('/[kind]/[id]', { kind: 'movie', id: `${movie.tmdbId}-${slugify(title)}` })}
		/>
	{/if}
	<div class="mx-auto max-w-2xl px-4 pt-8 sm:px-6 sm:pt-10">
		{#key data.uri}
			{#if data.viewer === data.did}
				<Conversation viewer={data.viewer} uri={data.uri} initial={data.thread} />
			{/if}
		{/key}
	</div>
</main>
