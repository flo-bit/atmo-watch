<script lang="ts">
	import { resolve } from '$app/paths';
	import { Button, Icon } from '@atmo-dev/kit';
	import { Check, Clock, Heart, Plus } from '@sketchyicons/svelte';
	import ActionToggle from './ActionToggle.svelte';
	import AddToListMenu from './AddToListMenu.svelte';
	import RatingInput from './RatingInput.svelte';
	import TrailerDialog from './TrailerDialog.svelte';
	import { localToday } from '$lib/diary';
	import { posterUrl } from '$lib/images';
	import {
		setLikedStatus,
		setWatchedStatus,
		setWatchlistStatus,
		type MediaListState
	} from '$lib/list-write.remote';
	import { loginDialog } from '$lib/login.svelte';
	import { reviewDialog } from '$lib/review.svelte';
	import { rateMedia } from '$lib/review-write.remote';
	import type { MediaSummary } from '$lib/types';

	type Toggle = 'watched' | 'liked' | 'watchlisted';

	function errorMessage(cause: unknown, fallback: string) {
		if (cause && typeof cause === 'object' && 'body' in cause) {
			const body = (cause as { body?: { message?: unknown } }).body;
			if (typeof body?.message === 'string') return body.message;
		}
		return cause instanceof Error ? cause.message : fallback;
	}

	let {
		item,
		did,
		trailerUrl = null,
		state: mediaState = null,
		loading = false,
		stateError = '',
		onStateChange = () => {},
		onRefresh = async () => {}
	}: {
		item: MediaSummary;
		did: string | null;
		trailerUrl?: string | null;
		state?: MediaListState | null;
		loading?: boolean;
		stateError?: string;
		onStateChange?: (state: MediaListState) => void;
		onRefresh?: () => Promise<void>;
	} = $props();

	let pending = $state<Toggle[]>([]);
	let rating = $derived(mediaState?.rating ?? 0);
	let ratingSaving = $state(false);
	let actionError = $state('');
	let showDiaryHint = $state(false);
	// Until the first state load, toggles show a spinner instead of a wrong "off".
	let waiting = $derived(Boolean(did) && loading && !mediaState);

	function media() {
		const imageUrl = posterUrl(item.poster, 'w500');
		return {
			creativeWorkType: item.creativeWorkType,
			tmdbId: item.tmdbId,
			title: item.title,
			...(imageUrl ? { posterUrl: imageUrl } : {})
		};
	}

	function update(patch: Partial<MediaListState>) {
		if (mediaState) onStateChange({ ...mediaState, ...patch });
	}

	const writers: Record<Toggle, (selected: boolean) => Promise<unknown>> = {
		watched: (watched) => setWatchedStatus({ media: media(), watched }),
		liked: (liked) => setLikedStatus({ media: media(), liked }),
		watchlisted: (selected) => setWatchlistStatus({ media: media(), selected })
	};

	async function toggle(key: Toggle) {
		if (!did) {
			loginDialog.show();
			return;
		}
		if (!mediaState || pending.includes(key)) return;

		actionError = '';
		showDiaryHint = false;
		const previous = mediaState[key];
		const next = !previous;
		if (key === 'watched' && !next && mediaState.diaryEntries > 0) {
			showDiaryHint = true;
			return;
		}

		update({ [key]: next });
		pending = [...pending, key];
		try {
			await writers[key](next);
		} catch (cause) {
			update({ [key]: previous });
			actionError = errorMessage(cause, 'Could not save. Try again.');
		} finally {
			pending = pending.filter((entry) => entry !== key);
		}
	}

	async function rate(next: number) {
		if (!did) {
			loginDialog.show();
			return;
		}
		if (!mediaState || ratingSaving) return;

		const previous = mediaState;
		actionError = '';
		showDiaryHint = false;
		update({ rating: next, ...(next > 0 ? { watched: true } : {}) });
		ratingSaving = true;
		try {
			await rateMedia({ media: media(), rating: next, today: localToday() });
			// The diary entry count may have changed; reload quietly.
			await onRefresh();
		} catch (cause) {
			onStateChange(previous);
			actionError = errorMessage(cause, 'Could not save the rating.');
		} finally {
			ratingSaving = false;
		}
	}

	function startLog() {
		if (!did) {
			loginDialog.show();
			return;
		}
		reviewDialog.show(item, { rating });
	}
</script>

<div class="flex w-full flex-col items-center gap-4 lg:w-auto lg:flex-row lg:gap-5">
	<Button
		type="button"
		onclick={startLog}
		class="order-3 inline-flex h-12 w-full max-w-lg items-center justify-center gap-2 rounded-full bg-base-50 px-6 text-sm font-bold text-base-950 shadow-xl shadow-black/30 transition hover:bg-base-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80 active:scale-[0.99] lg:order-1 lg:h-10 lg:w-auto lg:min-w-36 lg:px-5 lg:text-xs"
	>
		<Icon img={Plus} class="size-5 lg:size-4" strokeWidth={2.2} />
		Log
	</Button>

	<div class="order-2 flex items-center gap-2" aria-busy={ratingSaving}>
		<RatingInput
			value={rating}
			onchange={(value) => void rate(value)}
			disabled={waiting || ratingSaving}
			starClass="size-8 lg:size-7"
		/>
		{#if rating > 0}
			<button
				type="button"
				onclick={() => void rate(0)}
				disabled={ratingSaving}
				class="text-xs text-base-400 transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400 disabled:cursor-wait"
				aria-label="Clear rating"
			>
				clear
			</button>
		{/if}
	</div>

	<div class="order-1 flex items-start justify-center gap-1 sm:gap-2 lg:order-3">
		<ActionToggle
			icon={Check}
			label="watched"
			ariaLabel={mediaState?.watched ? 'Mark as unwatched' : 'Mark as watched'}
			pressed={mediaState?.watched ?? false}
			busy={waiting || pending.includes('watched')}
			onclick={() => void toggle('watched')}
		/>
		<ActionToggle
			icon={Heart}
			label="like"
			pressedLabel="liked"
			ariaLabel="Like"
			fillIcon
			pressed={mediaState?.liked ?? false}
			busy={waiting || pending.includes('liked')}
			onclick={() => void toggle('liked')}
		/>
		<ActionToggle
			icon={Clock}
			label="watchlist"
			ariaLabel="Watchlist"
			pressed={mediaState?.watchlisted ?? false}
			busy={waiting || pending.includes('watchlisted')}
			onclick={() => void toggle('watchlisted')}
		/>

		<span class="mx-1 mt-3 h-6 w-px shrink-0 bg-white/15 lg:mt-1.5" aria-hidden="true"></span>

		<AddToListMenu
			{item}
			{did}
			variant="action"
			state={mediaState}
			{loading}
			{stateError}
			{onStateChange}
			{onRefresh}
			compact
		/>
		{#if trailerUrl}
			<TrailerDialog url={trailerUrl} title={item.title} variant="action" compact />
		{/if}
	</div>
</div>

{#if showDiaryHint}
	<p class="mt-3 text-xs text-base-300" role="status">
		This has diary entries. Delete them first in
		<a
			href={resolve('/profile/[actor]/diary', { actor: did ?? '' })}
			class="font-semibold text-accent-400 hover:text-accent-300">your diary</a
		>.
	</p>
{:else if actionError || stateError}
	<p class="mt-3 text-xs text-red-300" role="alert">{actionError || stateError}</p>
{/if}
