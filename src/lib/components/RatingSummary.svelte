<script lang="ts">
	import { Icon } from '@atmo-dev/kit';
	import { Star } from '@sketchyicons/svelte';

	// Scores and ratings are on the 1–10 scale (half stars); shown as stars out of 5.
	let {
		score,
		count,
		histogram,
		friendsScore = null,
		friendsCount = 0
	}: {
		score: number | null;
		count: number;
		histogram: number[] | null;
		friendsScore?: number | null;
		friendsCount?: number;
	} = $props();

	let max = $derived(Math.max(1, ...(histogram ?? [])));

	function stars(rating: number) {
		const value = rating / 2;
		return `${Math.floor(value) ? '★'.repeat(Math.floor(value)) : ''}${value % 1 ? '½' : ''}`;
	}

	function plural(value: number, word: string) {
		return `${value.toLocaleString('en-US')} ${word}${value === 1 ? '' : 's'}`;
	}
</script>

{#snippet average(value: number, label: string, ariaLabel: string)}
	<div class="flex flex-col items-center" aria-label={ariaLabel} role="group">
		<span class="flex items-center gap-1 text-2xl font-semibold text-white tabular-nums">
			{(value / 2).toFixed(1)}
			<Icon img={Star} class="size-4 text-accent-400 [&_path]:fill-current" aria-hidden="true" />
		</span>
		<span class="text-[0.6875rem] text-base-400" aria-hidden="true">{label}</span>
	</div>
{/snippet}

{#if score !== null && count > 0}
	<div class="flex items-end justify-center gap-5" data-testid="rating-summary">
		{#if histogram}
			<div class="flex flex-col gap-1" aria-hidden="true">
				<div class="flex h-10 w-36 items-end gap-0.5 sm:w-44">
					{#each histogram as value, index (index)}
						<div
							class="min-h-px flex-1 rounded-t-sm bg-base-400/70 transition-colors hover:bg-accent-400"
							style:height={`${(value / max) * 100}%`}
							title={`${plural(value, 'rating')} of ${stars(index + 1)}`}
						></div>
					{/each}
				</div>
				<div class="flex justify-between text-base-500">
					<Icon img={Star} class="size-2.5 [&_path]:fill-current" />
					<span class="flex">
						{#each [1, 2, 3, 4, 5] as star (star)}
							<Icon img={Star} class="size-2.5 [&_path]:fill-current" />
						{/each}
					</span>
				</div>
			</div>
		{/if}

		{@render average(
			score,
			plural(count, 'rating'),
			`Average rating ${(score / 2).toFixed(1)} out of 5 from ${plural(count, 'rating')}`
		)}

		{#if friendsScore !== null && friendsCount > 0}
			{@render average(
				friendsScore,
				friendsCount === 1 ? '1 friend' : `${friendsCount} friends`,
				`Your friends' average ${(friendsScore / 2).toFixed(1)} out of 5 from ${plural(friendsCount, 'rating')}`
			)}
		{/if}
	</div>
{/if}
