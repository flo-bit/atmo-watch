<script lang="ts">
	import { errorMessage } from '$lib/utils';
	import { posterUrl } from '@atmo-dev/kit/watch-data';
	import { invalidateAll } from '$app/navigation';
	import { Modal, Button, Textarea, Checkbox, Input, Icon } from '@atmo-dev/kit';
	import { Heart } from '@sketchyicons/svelte';
	import { onDestroy, untrack } from 'svelte';
	import { localToday, reviewTextLimit } from '$lib/diary';
	import { reviewDialog } from '$lib/review.svelte';
	import { setLikedStatus } from '$lib/list-write.remote';
	import { posterStates } from '$lib/poster-state.svelte';
	import { deleteLog, loadLogDraft, saveLog } from '$lib/review-write.remote';
	import { RatingInput } from '@atmo-dev/kit/watch';

	let { did }: { did: string } = $props();
	let watchedDate = $state(localToday());
	let maxDate = $state(localToday());
	let isRevisit = $state(false);
	let rating = $state(0);
	let review = $state('');
	// A longer existing review (e.g. imported) can be edited up to the record limit.
	let reviewLimit = $state(reviewTextLimit());
	let containsSpoilers = $state(false);
	let liked = $state(false);
	let wasLiked = $state(false);
	let editingKind = $state<'review' | 'watched' | null>(null);
	let entryCid = $state<string>();
	let needsReload = $state(false);
	let loading = $state(false);
	let saving = $state(false);
	let deleting = $state(false);
	let confirmDelete = $state(false);
	let saved = $state(false);
	let logError = $state('');
	let closeTimer: ReturnType<typeof setTimeout> | undefined;
	onDestroy(() => clearTimeout(closeTimer));
	let busy = $derived(loading || saving || deleting || needsReload);
	let editing = $derived(editingKind !== null);
	// An existing review needs a rating or text; to remove both, delete the entry.
	let canSave = $derived(
		!busy &&
			!saved &&
			Boolean(watchedDate) &&
			watchedDate <= maxDate &&
			(editingKind !== 'review' || rating > 0 || Boolean(review.trim()))
	);

	$effect(() => {
		const item = reviewDialog.item;
		const entryUri = reviewDialog.entryUri;
		const initialRating = reviewDialog.rating;
		if (!reviewDialog.open || !item) return;
		// A dialog opened right after a save must not be closed by that save's timer.
		clearTimeout(closeTimer);

		const today = localToday();
		watchedDate = today;
		maxDate = today;
		isRevisit = false;
		rating = entryUri ? 0 : initialRating;
		review = '';
		reviewLimit = reviewTextLimit();
		containsSpoilers = false;
		liked = false;
		wasLiked = false;
		editingKind = null;
		entryCid = undefined;
		needsReload = false;
		loading = true;
		saving = false;
		deleting = false;
		confirmDelete = false;
		saved = false;
		logError = '';

		let cancelled = false;
		const request = untrack(() =>
			loadLogDraft({
				expectedDid: did,
				media: { creativeWorkType: item.creativeWorkType, tmdbId: item.tmdbId },
				...(entryUri ? { entryUri } : {})
			})
		);
		void request
			.then((draft) => {
				if (cancelled) return;
				liked = draft.liked;
				wasLiked = draft.liked;
				if (draft.entry) {
					editingKind = draft.entry.kind;
					entryCid = draft.entry.cid;
					if (draft.entry.watchedDate) watchedDate = draft.entry.watchedDate;
					if (watchedDate > maxDate) maxDate = watchedDate;
					isRevisit = draft.entry.isRevisit;
					rating = draft.entry.rating;
					review = draft.entry.text;
					reviewLimit = reviewTextLimit(draft.entry.text);
					containsSpoilers = draft.entry.containsSpoilers;
				} else {
					isRevisit = draft.previouslyLogged;
				}
			})
			.catch((cause: unknown) => {
				if (cancelled) return;
				needsReload = true;
				logError = errorMessage(cause, 'Could not load this entry.');
			})
			.finally(() => {
				if (!cancelled) loading = false;
			});

		return () => {
			cancelled = true;
		};
	});

	function markChanged() {
		saved = false;
		confirmDelete = false;
		logError = '';
	}

	function handleRatingShortcut(event: KeyboardEvent) {
		if (!reviewDialog.open || busy || event.metaKey || event.ctrlKey || event.altKey) {
			return;
		}
		if (!/^[0-9]$/.test(event.key)) return;

		const target = event.target;
		if (
			target instanceof HTMLTextAreaElement ||
			(target instanceof HTMLInputElement && !['radio', 'checkbox'].includes(target.type)) ||
			(target instanceof HTMLElement && target.isContentEditable)
		) {
			return;
		}

		event.preventDefault();
		rating = Number(event.key);
		markChanged();
	}

	function finish() {
		saved = true;
		// A log or a deleted entry changes the title's watched state and diary count.
		if (reviewDialog.item) posterStates.reload(reviewDialog.item);
		void invalidateAll();
		closeTimer = setTimeout(() => reviewDialog.hide(), 500);
	}

	async function save() {
		const item = reviewDialog.item;
		if (!item || !canSave) return;

		saving = true;
		saved = false;
		logError = '';

		try {
			// Entries opened from the diary or a review carry the record's own poster
			// (a CDN URL); only TMDB posters are sent, the server keeps the stored one.
			const tmdbUrl = posterUrl(item.poster, 'w500');
			const imageUrl = tmdbUrl?.startsWith('https://image.tmdb.org/t/p/') ? tmdbUrl : undefined;
			const media = {
				creativeWorkType: item.creativeWorkType,
				tmdbId: item.tmdbId,
				title: item.title,
				...(imageUrl ? { posterUrl: imageUrl } : {})
			};
			const expectedDid = did;
			await saveLog({
				expectedDid,
				media,
				...(reviewDialog.entryUri ? { entryUri: reviewDialog.entryUri, entryCid } : {}),
				watchedDate,
				rating,
				text: review,
				containsSpoilers,
				isRevisit
			});
			if (liked !== wasLiked) {
				await setLikedStatus({ expectedDid, media, liked });
				wasLiked = liked;
			}
			finish();
		} catch (cause) {
			needsReload = true;
			logError = errorMessage(
				cause,
				'Could not confirm the save. Check your diary before trying again.'
			);
			posterStates.reload(item);
			void invalidateAll();
		} finally {
			saving = false;
		}
	}

	async function remove() {
		const entryUri = reviewDialog.entryUri;
		const item = reviewDialog.item;
		if (!entryUri || !entryCid || !item || busy) return;
		if (!confirmDelete) {
			confirmDelete = true;
			return;
		}

		deleting = true;
		logError = '';
		try {
			await deleteLog({
				expectedDid: did,
				entryUri,
				entryCid,
				media: { creativeWorkType: item.creativeWorkType, tmdbId: item.tmdbId }
			});
			finish();
		} catch (cause) {
			needsReload = true;
			logError = errorMessage(cause, 'Could not confirm deletion. Check your diary.');
			posterStates.reload(item);
			void invalidateAll();
		} finally {
			deleting = false;
		}
	}
</script>

<svelte:window onkeydown={handleRatingShortcut} />

<Modal
	bind:open={reviewDialog.open}
	title={editing ? 'edit entry' : 'log'}
	class="max-w-sm p-5 sm:p-5 dark:bg-base-950 [&_h2]:text-sm [&>header]:mb-4"
>
	{#if reviewDialog.item}
		<div class:opacity-60={loading} class="mt-5">
			<div class="flex items-center gap-4">
				<div class="h-24 w-16 shrink-0 overflow-hidden rounded-md bg-base-900">
					{#if reviewDialog.item.poster}
						<img
							src={posterUrl(reviewDialog.item.poster, 'w185')}
							alt="Poster for {reviewDialog.item.title}"
							class="size-full object-cover"
						/>
					{/if}
				</div>
				<div class="min-w-0">
					<div class="truncate font-semibold">{reviewDialog.item.title}</div>
					<div
						class:pointer-events-none={busy}
						class="mt-2 flex items-center gap-2"
						aria-disabled={busy}
					>
						<RatingInput bind:value={rating} onchange={markChanged} />
						{#if rating > 0}
							<button
								type="button"
								onclick={() => {
									rating = 0;
									markChanged();
								}}
								class="text-xs text-base-500 transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400"
								aria-label="Clear rating"
							>
								clear
							</button>
						{/if}
						<button
							type="button"
							onclick={() => {
								liked = !liked;
								markChanged();
							}}
							aria-pressed={liked}
							aria-label="Like"
							class={`ml-1 inline-flex size-8 items-center justify-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-400 ${liked ? 'text-accent-400 hover:text-accent-300' : 'text-base-600 hover:text-white'}`}
						>
							<Icon
								img={Heart}
								class={`size-6 ${liked ? '[&_path]:fill-current' : ''}`}
								strokeWidth={1.8}
								aria-hidden="true"
							/>
						</button>
					</div>
				</div>
			</div>

			<div class="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2">
				<label class="flex items-center gap-2 text-xs text-base-300">
					watched on
					<Input
						type="date"
						bind:value={watchedDate}
						oninput={markChanged}
						max={maxDate}
						min="1870-01-01"
						required
						disabled={busy}
						class="h-8 w-auto px-2 text-xs [color-scheme:dark] dark:bg-base-900"
					/>
				</label>

				<label class="flex w-fit cursor-pointer items-center gap-2 text-xs text-base-300">
					<Checkbox
						bind:checked={isRevisit}
						onchange={markChanged}
						disabled={busy}
						class="dark:bg-base-900"
					/>
					rewatch
				</label>
			</div>

			<label for="review-text" class="sr-only">Review</label>
			<Textarea
				id="review-text"
				bind:value={review}
				oninput={markChanged}
				disabled={busy}
				rows={4}
				maxlength={reviewLimit}
				placeholder="write a review (optional)"
				class="mt-4 resize-none text-sm dark:bg-base-900"
			></Textarea>

			<label class="mt-3 flex w-fit cursor-pointer items-center gap-2 text-xs text-base-300">
				<Checkbox
					bind:checked={containsSpoilers}
					onchange={markChanged}
					disabled={busy}
					class="dark:bg-base-900"
				/>
				contains spoilers
			</label>
		</div>

		{#if logError}
			<p class="mt-3 text-sm text-red-300" role="alert">{logError}</p>
		{/if}

		<div class="mt-4 flex gap-2">
			{#if editing}
				<Button
					type="button"
					variant="secondary"
					onclick={remove}
					disabled={busy || saved}
					size="sm"
					class={confirmDelete ? 'dark:text-red-300' : ''}
				>
					{deleting ? 'deleting…' : confirmDelete ? 'really delete?' : 'delete'}
				</Button>
			{/if}
			<Button type="button" onclick={save} disabled={!canSave} size="sm" class="flex-1">
				{loading ? 'loading…' : saving ? 'saving…' : saved ? 'saved' : editing ? 'save' : 'log'}
			</Button>
		</div>
	{/if}
</Modal>
