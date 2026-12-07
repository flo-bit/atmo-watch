<script lang="ts">
	import DefaultOpenGraphImage from '$lib/components/DefaultOpenGraphImage.svelte';
	import HomeSignedIn from '$lib/components/home/HomeSignedIn.svelte';
	import HomeSignedOut from '$lib/components/home/HomeSignedOut.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const title = 'atmo.watch: a diary for movies and TV';
	const description =
		'Log, rate and review movies and TV shows. Your diary lives in your own Atmosphere account, and you can bring your Letterboxd history.';
</script>

<svelte:head>
	<title>{title}</title>
	<meta name="description" content={description} />
	<link rel="canonical" href="https://atmo.watch/" />
	<meta property="og:type" content="website" />
	<meta property="og:site_name" content="atmo.watch" />
	<meta property="og:url" content="https://atmo.watch/" />
	<meta property="og:title" content={title} />
	<meta property="og:description" content={description} />
	<meta name="twitter:title" content={title} />
	<meta name="twitter:description" content={description} />
</svelte:head>

<DefaultOpenGraphImage />

{#if data.did}
	<HomeSignedIn {data} />
{:else}
	<HomeSignedOut {data} />
{/if}
