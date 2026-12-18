<script lang="ts">
	import { page } from '$app/state';
	import type { PageData } from './$types';
	import Avatar from '$lib/components/Avatar.svelte';
	import SectionToggle from '$lib/components/SectionToggle.svelte';
	import Container from '$lib/components/Container.svelte';
	import DefaultOpenGraphImage from '$lib/components/DefaultOpenGraphImage.svelte';
	import { PosterGrid } from '@atmo-dev/kit/watch';
	import { links } from '$lib/watch-cards';
	import PosterActions from '$lib/components/PosterActions.svelte';
	import { tmdbProfileUrl } from '@atmo-dev/kit/watch-data';

	let { data }: { data: PageData } = $props();
	let showFullBiography = $state(false);
	let truncated = $state(false);
	function measureBiography(el: HTMLElement) {
		const observer = new ResizeObserver(() => (truncated = el.scrollHeight > el.clientHeight + 1));
		observer.observe(el);
		return () => observer.disconnect();
	}
	let canonicalUrl = $derived(`${page.url.origin}${page.url.pathname}`);
	let description = $derived(
		data.personDetails.biography || `Movies and TV shows featuring ${data.personDetails.name}`
	);

	function calculateAge(birthday: string, deathday: string | null) {
		const birth = new Date(`${birthday}T00:00:00Z`);
		const end = deathday ? new Date(`${deathday}T00:00:00Z`) : new Date();
		let age = end.getUTCFullYear() - birth.getUTCFullYear();
		const birthdayHasPassed =
			end.getUTCMonth() > birth.getUTCMonth() ||
			(end.getUTCMonth() === birth.getUTCMonth() && end.getUTCDate() >= birth.getUTCDate());

		if (!birthdayHasPassed) age -= 1;
		return age;
	}
</script>

<svelte:head>
	<title>{data.personDetails.name} | skywatched</title>
	<meta name="description" content={description} />
	<meta name="robots" content="noindex, nofollow" />
	<meta property="og:url" content={canonicalUrl} />
	<meta property="og:type" content="profile" />
	<meta property="og:title" content={`${data.personDetails.name} | skywatched`} />
	<meta property="og:description" content={description} />
	{#if data.personDetails.profile_path}
		<meta property="og:image" content={tmdbProfileUrl(data.personDetails.profile_path, 'h632')} />
	{/if}
</svelte:head>

{#if !data.personDetails.profile_path}
	<DefaultOpenGraphImage />
{/if}

<Container class="relative z-10 pt-4 pb-8">
	<div class="flex items-center gap-4 px-4 pt-8">
		<Avatar
			src={tmdbProfileUrl(data.personDetails.profile_path, 'h632')}
			alt={data.personDetails.name}
			shape="rounded"
			class="aspect-4/5 w-36 shrink-0 sm:w-44"
		/>

		<div class="flex flex-col gap-2">
			<h1 class="max-w-xl text-2xl font-semibold text-white sm:text-4xl">
				{data.personDetails.name}
			</h1>
			{#if data.personDetails.birthday}
				<p class="text-sm text-base-300">
					{calculateAge(data.personDetails.birthday, data.personDetails.deathday)} years old
				</p>
			{/if}
		</div>
	</div>

	<div class="px-4 pt-4 text-sm text-white">
		{#if data.personDetails.biography}
			<section class="mb-8 max-w-2xl">
				<h2 class="mb-2 text-lg font-semibold">overview</h2>
				<p {@attach measureBiography} class={showFullBiography ? '' : 'line-clamp-4'}>
					{data.personDetails.biography}
				</p>
				{#if showFullBiography || truncated}
					<SectionToggle bind:expanded={showFullBiography} section="Biography" />
				{/if}
			</section>
		{/if}

		{#if data.combinedCredits.length > 0}
			<section class="mb-4 max-w-2xl">
				<h2 class="mb-2 text-lg font-semibold">appearing in</h2>
				<PosterGrid items={data.combinedCredits} nofollow {links}>
					{#snippet actions(card, item)}
						<PosterActions {item} overlayClass="aspect-2/3">{@render card()}</PosterActions>
					{/snippet}
				</PosterGrid>
			</section>
		{/if}
	</div>
</Container>
