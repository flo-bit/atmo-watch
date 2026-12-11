<script lang="ts">
	import type { MediaRatingSummary } from '$lib/reviews.server';
	import type { ExternalRating } from '$lib/types';
	import ExternalRatings from './ExternalRatings.svelte';
	import { RatingSummary } from '@atmo-dev/kit/watch';

	// The title's score block: atmo.watch histogram and average (plus friends'
	// average when signed in), with TMDB/IMDb/RT below it as secondary.
	let {
		summary,
		friendsScore = null,
		friendsCount = 0,
		imdbId,
		imdbVotes,
		ratings,
		tmdbScore,
		tmdbRatingCount,
		tmdbUrl,
		class: className = ''
	}: {
		summary: MediaRatingSummary;
		friendsScore?: number | null;
		friendsCount?: number;
		imdbId: string | null;
		imdbVotes: string | null;
		ratings: ExternalRating[];
		tmdbScore: number | null;
		tmdbRatingCount: number | null;
		tmdbUrl: string;
		class?: string;
	} = $props();
</script>

<div class={`flex flex-col items-center gap-3 ${className}`}>
	<RatingSummary
		score={summary.score}
		count={summary.count}
		histogram={summary.histogram}
		{friendsScore}
		{friendsCount}
	/>
	<div class="opacity-70 transition-opacity hover:opacity-100">
		<ExternalRatings
			popfeedScore={null}
			popfeedRatingCount={0}
			{imdbId}
			{imdbVotes}
			{ratings}
			{tmdbScore}
			{tmdbRatingCount}
			{tmdbUrl}
		/>
	</div>
</div>
