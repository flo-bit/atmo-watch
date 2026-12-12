<script lang="ts">
	import {
		backdropUrl,
		logoUrl,
		type MediaImage,
		posterUrl,
		stillUrl
	} from '@atmo-dev/kit/watch-data';
	import type { Snippet } from 'svelte';
	import type { ResolvedPathname } from '$app/types';
	import type { MediaLogo } from '$lib/types';

	let {
		title,
		backdrop = null,
		backdropVariant = 'backdrop',
		fallbackPoster = null,
		logo = null,
		href,
		titleIsHeading = true,
		children,
		aside
	}: {
		title: string;
		backdrop?: MediaImage | null;
		backdropVariant?: 'backdrop' | 'still';
		fallbackPoster?: MediaImage | null;
		logo?: MediaLogo | null;
		href?: ResolvedPathname;
		titleIsHeading?: boolean;
		/** Shown under the title, in the same centered column. */
		children?: Snippet;
		/** Desktop: a column right of the title, its top level with the title's. Below `children` on smaller screens. */
		aside?: Snippet;
	} = $props();

	let imageUrl = $derived(
		backdrop
			? backdropVariant === 'still'
				? stillUrl(backdrop, 'original')
				: backdropUrl(backdrop, 'w1280')
			: posterUrl(fallbackPoster, 'w780')
	);
	let originalImageUrl = $derived(
		backdrop
			? backdropVariant === 'still'
				? stillUrl(backdrop, 'original')
				: backdropUrl(backdrop, 'original')
			: posterUrl(fallbackPoster, 'original')
	);
	let backdropSources = $derived(
		backdrop && backdropVariant === 'backdrop'
			? `${backdropUrl(backdrop, 'w780')} 780w, ${imageUrl} 1280w`
			: undefined
	);
	let titleLogoUrl = $derived(logoUrl(logo?.path, 'w500'));
	let titleLogoOriginalUrl = $derived(logoUrl(logo?.path, 'original'));
	// The backdrop ends at the bottom of the title, with or without an aside.
	let backdropArea = $derived(
		aside ? 'relative col-span-full col-start-1 row-span-2 row-start-1' : 'absolute inset-0'
	);
</script>

{#snippet titleContent()}
	{#if titleIsHeading}
		<h1
			class={titleLogoUrl
				? 'sr-only'
				: 'media-page-wordmark text-[2.5rem] leading-[1.05] font-bold tracking-tight text-white drop-shadow-xl sm:text-5xl'}
		>
			{title}
		</h1>
	{:else}
		<span
			class={titleLogoUrl
				? 'sr-only'
				: 'media-page-wordmark block text-[2.5rem] leading-[1.05] font-bold tracking-tight text-white drop-shadow-xl sm:text-5xl'}
		>
			{title}
		</span>
	{/if}

	{#if titleLogoUrl && titleLogoOriginalUrl}
		<picture class="contents">
			<source srcset={`${titleLogoUrl} 1x, ${titleLogoOriginalUrl} 2x`} />
			<img
				src={titleLogoUrl}
				alt=""
				width={logo?.width}
				height={logo?.height}
				class="media-page-wordmark mx-auto max-h-36 w-full max-w-[20rem] object-contain drop-shadow-[0_4px_16px_rgba(0,0,0,0.8)] sm:max-w-sm"
			/>
		</picture>
	{/if}
{/snippet}

<!-- With an aside the hero is a grid: a spacer row (the old top padding), the title, then the
     rest. The backdrop covers only the first two rows, so it is as tall as without an aside. On
     desktop an empty column mirrors the aside, which keeps the title centered on the page. -->
<div
	class={aside
		? `relative isolate mx-auto grid w-full max-w-[96rem] grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(1rem,1fr)_15rem_minmax(0,36rem)_15rem_minmax(1rem,1fr)] lg:gap-x-6 ${imageUrl ? 'grid-rows-[35svh_auto_auto_auto] lg:grid-rows-[50svh_auto_1fr]' : 'grid-rows-[3.5rem_auto_auto_auto] lg:grid-rows-[3.5rem_auto_1fr]'}`
		: `relative isolate mx-auto w-full max-w-[96rem] ${imageUrl ? 'pt-[35svh] lg:pt-[50svh]' : 'pt-14'}`}
>
	{#if imageUrl}
		{#key imageUrl}
			{#if href}
				<a
					{href}
					aria-label={`View ${title}`}
					class={`z-0 block focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent-400 ${backdropArea}`}
				>
					<picture class="contents">
						{#if originalImageUrl}
							<source media="(min-width: 1024px)" srcset={originalImageUrl} />
						{/if}
						<img
							src={imageUrl}
							srcset={backdropSources}
							fetchpriority="high"
							alt=""
							class="media-page-backdrop size-full object-cover object-center"
							style="-webkit-mask-image: linear-gradient(to bottom, black 0%, black 40%, transparent 100%); mask-image: linear-gradient(to bottom, black 0%, black 40%, transparent 100%);"
						/>
					</picture>
				</a>
			{:else}
				<div class={`pointer-events-none z-0 ${backdropArea}`}>
					<picture class="contents">
						{#if originalImageUrl}
							<source
								media={backdropSources
									? '(min-width: 1024px) and (min-resolution: 1.5dppx), (min-width: 1536px)'
									: '(min-width: 1024px)'}
								srcset={originalImageUrl}
							/>
						{/if}
						<img
							src={imageUrl}
							srcset={backdropSources}
							fetchpriority="high"
							alt=""
							class="media-page-backdrop absolute inset-0 size-full object-cover object-center"
							style="-webkit-mask-image: linear-gradient(to bottom, black 0%, black 40%, transparent 100%); mask-image: linear-gradient(to bottom, black 0%, black 40%, transparent 100%);"
						/>
					</picture>
				</div>
			{/if}
		{/key}
	{/if}

	{#if aside}
		<div
			class="relative z-10 col-start-1 row-start-2 mx-auto w-full max-w-3xl min-w-0 px-4 text-center sm:px-8 lg:col-start-3 lg:px-0"
		>
			{@render titleContent()}
		</div>
		<div
			class="relative z-10 col-start-1 row-start-3 mx-auto w-full max-w-4xl min-w-0 px-4 text-center sm:px-8 md:pl-24 lg:col-start-3 lg:px-0"
		>
			{@render children?.()}
		</div>
		<div
			class="relative z-10 col-start-1 row-start-4 w-full px-4 sm:px-8 md:pl-24 lg:col-start-4 lg:row-span-2 lg:row-start-2 lg:px-0"
		>
			<div class="mx-auto mt-6 w-full max-w-sm lg:mt-0">
				{@render aside()}
			</div>
		</div>
	{:else if href}
		<a
			{href}
			class="relative z-10 mx-auto block max-w-3xl px-4 text-center transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent-400 sm:px-8"
		>
			{@render titleContent()}
		</a>
	{:else}
		<div class="relative z-10 mx-auto max-w-3xl px-4 text-center sm:px-8">
			{@render titleContent()}
			{@render children?.()}
		</div>
	{/if}
</div>
