<script lang="ts">
	import { handleLabel } from '$lib/handles';
	import { resolve } from '$app/paths';
	import { Icon } from '@atmo-dev/kit';
	import { AlignLeft, Image as ImageIcon, Pencil, Repeat } from '@sketchyicons/svelte';
	import Container from '$lib/components/Container.svelte';
	import DefaultOpenGraphImage from '$lib/components/DefaultOpenGraphImage.svelte';
	import Rating from '$lib/components/Rating.svelte';
	import { dayOfMonth, groupByMonth } from '$lib/diary';
	import { posterUrl } from '$lib/images';
	import { reviewDialog } from '$lib/review.svelte';
	import type { DiaryEntry } from '$lib/types';
	import { slugify, toMediaRouteKind } from '$lib/utils';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	let months = $derived(groupByMonth(data.entries));
	let isOwner = $derived(data.did === data.profile.did);
	let profileUrl = $derived(resolve('/profile/[actor]', { actor: data.profile.handle }));
	let diaryUrl = $derived(resolve('/profile/[actor]/diary', { actor: data.profile.handle }));
	let olderQuery = $derived(
		data.cursor ? new URLSearchParams({ before: data.cursor }).toString() : null
	);

	function itemUrl(entry: DiaryEntry) {
		return resolve('/[kind]/[id]', {
			kind: toMediaRouteKind(entry.media.creativeWorkType),
			id: `${entry.media.tmdbId}-${slugify(entry.media.title)}`
		});
	}

	function reviewUrl(entry: DiaryEntry) {
		return resolve('/profile/[actor]/review/[rkey]', {
			actor: data.profile.handle,
			rkey: entry.uri.split('/').at(-1) ?? ''
		});
	}

	function edit(entry: DiaryEntry) {
		reviewDialog.show(entry.media, { entryUri: entry.uri });
	}
</script>

<svelte:head>
	<title>Diary of {handleLabel(data.profile.handle)} | atmo.watch</title>
	<meta
		name="description"
		content={`Everything ${handleLabel(data.profile.handle)} watched, by date.`}
	/>
	{#if !data.firstPage}
		<meta name="robots" content="noindex" />
	{/if}
</svelte:head>

<DefaultOpenGraphImage />

<main class="min-h-dvh bg-base-950 pb-16 text-base-50">
	<Container class="px-4 pt-6 sm:pt-10">
		<div class="mx-auto max-w-2xl">
			<h1 class="text-lg font-semibold tracking-tight">
				<a href={profileUrl} class="text-base-400 transition-colors hover:text-white">
					{data.profile.displayName || handleLabel(data.profile.handle)}
				</a>
				<span class="text-base-600" aria-hidden="true">/</span>
				diary
			</h1>

			{#if months.length === 0}
				<p class="mt-8 text-sm text-base-400">
					{data.firstPage ? 'Nothing logged yet.' : 'No older entries.'}
				</p>
			{/if}

			{#each months as month (month.key)}
				<section class="mt-8" aria-labelledby={`month-${month.key}`}>
					<h2
						id={`month-${month.key}`}
						class="border-b border-white/10 pb-2 text-xs font-semibold tracking-wide text-base-400 uppercase"
					>
						{month.label}
					</h2>
					<ol>
						{#each month.entries as entry (entry.uri)}
							<li class="flex items-center gap-3 border-b border-white/5 py-2.5 sm:gap-4">
								<span
									class="w-7 shrink-0 text-right text-lg font-semibold text-base-300 tabular-nums sm:w-8 sm:text-xl"
								>
									<time datetime={entry.watchedDate}>{dayOfMonth(entry.watchedDate)}</time>
								</span>

								<a
									href={itemUrl(entry)}
									aria-hidden="true"
									tabindex="-1"
									class="block aspect-2/3 w-9 shrink-0 overflow-hidden rounded border border-white/10 bg-base-900 sm:w-10"
								>
									{#if entry.media.poster}
										<img
											src={posterUrl(entry.media.poster, 'w92')}
											alt=""
											class="size-full object-cover"
											loading="lazy"
										/>
									{:else}
										<span class="flex size-full items-center justify-center text-base-600">
											<Icon img={ImageIcon} class="size-4" strokeWidth={1.5} />
										</span>
									{/if}
								</a>

								<div class="min-w-0 flex-1">
									<a
										href={itemUrl(entry)}
										class="line-clamp-1 text-sm font-medium text-white transition-colors hover:text-accent-300"
									>
										{entry.media.title}
									</a>
									{#if entry.media.year}
										<span class="text-xs text-base-500">{entry.media.year}</span>
									{/if}
								</div>

								<div class="flex shrink-0 items-center gap-2.5 text-base-500">
									<span class="hidden w-[4.375rem] justify-end sm:flex">
										<Rating rating={entry.rating} size="size-3.5" />
									</span>
									<span class="flex sm:hidden">
										<Rating rating={entry.rating} size="size-3" />
									</span>
									<span class="flex w-4 justify-center">
										{#if entry.isRevisit}
											<span title="rewatch">
												<Icon img={Repeat} class="size-3.5" strokeWidth={1.8} aria-hidden="true" />
												<span class="sr-only">rewatch</span>
											</span>
										{/if}
									</span>
									<span class="flex w-4 justify-center">
										{#if entry.hasText}
											<a
												href={reviewUrl(entry)}
												title="read review"
												class="transition-colors hover:text-accent-300"
											>
												<Icon
													img={AlignLeft}
													class="size-3.5"
													strokeWidth={1.8}
													aria-hidden="true"
												/>
												<span class="sr-only">Read review of {entry.media.title}</span>
											</a>
										{/if}
									</span>
									{#if isOwner}
										<button
											type="button"
											onclick={() => edit(entry)}
											title="edit"
											class="-m-1 rounded p-1 transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-accent-400"
										>
											<Icon img={Pencil} class="size-3.5" strokeWidth={1.8} aria-hidden="true" />
											<span class="sr-only">Edit entry for {entry.media.title}</span>
										</button>
									{/if}
								</div>
							</li>
						{/each}
					</ol>
				</section>
			{/each}

			{#if !data.firstPage || data.cursor}
				<nav class="mt-8 flex items-center justify-between text-xs font-semibold">
					{#if !data.firstPage}
						<a href={diaryUrl} class="text-base-400 transition-colors hover:text-white">newest</a>
					{:else}
						<span></span>
					{/if}
					{#if olderQuery}
						<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved path plus a query string -->
						<a
							href={`${resolve('/profile/[actor]/diary', { actor: data.profile.handle })}?${olderQuery}`}
							class="inline-flex h-8 items-center rounded-full border border-white/15 bg-white/[0.07] px-3 text-white transition-colors hover:bg-white/[0.12]"
						>
							older
						</a>
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
					{/if}
				</nav>
			{/if}
		</div>
	</Container>
</main>
