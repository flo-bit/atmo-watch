<script lang="ts">
	import { type MediaSummary, posterUrl } from '@atmo-dev/kit/watch-data';
	import { resolve } from '$app/paths';
	import { Button, Icon } from '@atmo-dev/kit';
	import { Clock, Eye, Heart, Plus } from '@sketchyicons/svelte';
	import ActionToggle from './ActionToggle.svelte';
	import AddToListMenu from './AddToListMenu.svelte';
	import { RatingInput } from '@atmo-dev/kit/watch';
	import TrailerDialog from './TrailerDialog.svelte';
	import { localToday } from '$lib/diary';
	import {
		setLikedStatus,
		setWatchedStatus,
		setWatchlistStatus,
		type MediaListState
	} from '$lib/list-write.remote';
	import { loginDialog } from '$lib/login.svelte';
	import { reviewDialog } from '$lib/review.svelte';
	import { rateMedia } from '$lib/review-write.remote';

	import { viewerError } from '$lib/viewer';

	type Toggle = 'watched' | 'liked' | 'watchlisted';

	let {
		item,
		did,
		trailerUrl = null,
		solid = false,
		state: mediaState = null,
		loading = false,
		stateError = '',
		onStateChange = () => {},
		onRefresh = async () => {}
	}: {
		item: MediaSummary;
		did: string | null;
		trailerUrl?: string | null;
		/** On desktop, an opaque surface for pages without a backdrop behind the panel. */
		solid?: boolean;
		state?: MediaListState | null;
		loading?: boolean;
		stateError?: string;
		onStateChange?: (state: MediaListState) => void;
		onRefresh?: (authoritative?: boolean) => Promise<void>;
	} = $props();

	let pending = $state<Toggle[]>([]);
	let rating = $derived(mediaState?.rating ?? 0);
	let ratingSaving = $state(false);
	let actionError = $state('');
	let showDiaryHint = $state(false);
	// Leftovers from before signing out are not shown.
	let shownActionError = $derived(did ? actionError : '');
	let shownDiaryHint = $derived(Boolean(did) && showDiaryHint);
	// Until the first state load, the controls are dimmed instead of showing a wrong "off".
	// Also true before hydration starts the request, so nothing flashes as "off".
	let waiting = $derived(Boolean(did) && !mediaState && (loading || !stateError));
	// Signed in but without state (loading, or the load failed): toggles and stars can't act.
	let unavailable = $derived(Boolean(did) && !mediaState);
	let ratingLabel = $derived(rating > 0 ? String(rating / 2) : '');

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

	const writers: Record<Toggle, (expectedDid: string, selected: boolean) => Promise<unknown>> = {
		watched: (expectedDid, watched) => setWatchedStatus({ expectedDid, media: media(), watched }),
		liked: (expectedDid, liked) => setLikedStatus({ expectedDid, media: media(), liked }),
		watchlisted: async (expectedDid, selected) => {
			const result = await setWatchlistStatus({
				expectedDid,
				media: media(),
				selected,
				expected: mediaState?.watchlistTargets ?? []
			});
			update({ watchlisted: selected, watchlistTargets: result.targets });
		}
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
			await writers[key](did, next);
		} catch (cause) {
			update({ [key]: previous });
			actionError = viewerError(cause, 'Could not save. Try again.');
			if (key === 'watchlisted') await onRefresh(true);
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
			await rateMedia({
				expectedDid: did,
				media: media(),
				rating: next,
				today: localToday(),
				expected: (next ? previous.latestTarget : previous.ratingTarget) ?? null
			});
		} catch (cause) {
			onStateChange(previous);
			actionError = viewerError(cause, 'Could not save the rating.');
		}
		// Even a failed conversion may have changed the diary. Never repeat the clear.
		try {
			await onRefresh(Boolean(actionError));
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

<div
	data-testid="media-actions"
	class={`w-full overflow-hidden rounded-2xl border border-white/10 bg-black/25 text-white backdrop-blur-xl ${solid ? 'lg:bg-base-900' : 'lg:bg-black/45'}`}
	aria-busy={waiting}
>
	<div
		class={`transition-opacity ${unavailable ? 'pointer-events-none opacity-40' : ''} ${waiting ? 'motion-safe:animate-pulse' : ''}`}
		inert={unavailable}
	>
		<div class="grid grid-cols-3 gap-1 p-1.5">
			<ActionToggle
				icon={Eye}
				label="watched"
				ariaLabel={mediaState?.watched ? 'Mark as unwatched' : 'Mark as watched'}
				pressed={mediaState?.watched ?? false}
				busy={pending.includes('watched')}
				onclick={() => void toggle('watched')}
			/>
			<ActionToggle
				icon={Heart}
				label="like"
				pressedLabel="liked"
				ariaLabel="Like"
				fillIcon
				pressed={mediaState?.liked ?? false}
				busy={pending.includes('liked')}
				onclick={() => void toggle('liked')}
			/>
			<ActionToggle
				icon={Clock}
				label="watchlist"
				ariaLabel="Watchlist"
				pressed={mediaState?.watchlisted ?? false}
				busy={pending.includes('watchlisted')}
				onclick={() => void toggle('watchlisted')}
			/>
		</div>

		<div
			class={`mx-4 flex flex-col items-center gap-2 border-t border-white/10 pt-4 ${rating > 0 ? 'pb-3' : 'pb-4'}`}
		>
			<RatingInput
				value={rating}
				onchange={(value) => void rate(value)}
				busy={ratingSaving}
				disabled={waiting}
				starClass="size-10 lg:size-8"
			/>
			{#if rating > 0}
				<p class="flex h-4 items-center gap-1.5 text-xs leading-none text-base-400">
					<span>rated <span class="font-semibold text-white tabular-nums">{ratingLabel}</span></span
					>
					<span aria-hidden="true">·</span>
					<button
						type="button"
						onclick={() => void rate(0)}
						disabled={ratingSaving}
						class="relative transition-colors after:absolute after:-inset-3 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400 disabled:cursor-wait"
						aria-label="Clear rating"
					>
						clear
					</button>
				</p>
			{/if}
		</div>
	</div>

	<div class="px-3 pb-3">
		<Button
			type="button"
			onclick={startLog}
			class="inline-flex h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-base-50 px-4 text-sm font-semibold text-base-950 transition hover:bg-base-200 focus-visible:outline-2 focus-visible:outline-offset-2 active:scale-[0.99] lg:h-10 dark:focus-visible:outline-white/80"
		>
			<Icon img={Plus} class="size-4" strokeWidth={2.2} />
			Log
		</Button>
	</div>

	<div class="flex divide-x divide-white/10 border-t border-white/10">
		<AddToListMenu
			{item}
			{did}
			variant="row"
			state={mediaState}
			{loading}
			{stateError}
			{onStateChange}
			{onRefresh}
		/>
		{#if trailerUrl}
			<TrailerDialog url={trailerUrl} title={item.title} variant="row" />
		{/if}
	</div>

	{#if shownDiaryHint}
		<p class="border-t border-white/10 px-4 py-3 text-xs leading-5 text-base-300" role="status">
			This has diary entries. Delete them first in
			<a
				href={resolve('/profile/[actor]/diary', { actor: did ?? '' })}
				class="font-semibold text-accent-400 hover:text-accent-300">your diary</a
			>.
		</p>
	{:else if shownActionError || stateError}
		<p class="border-t border-white/10 px-4 py-3 text-xs leading-5 text-red-300" role="alert">
			{shownActionError || stateError}
			{#if !mediaState}
				<button
					type="button"
					onclick={() => void onRefresh(true)}
					class="font-semibold text-base-100 underline underline-offset-2 hover:text-white"
				>
					retry
				</button>
			{/if}
		</p>
	{/if}
</div>
