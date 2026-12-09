<script lang="ts">
	import type { PreviewFilm } from '$lib/letterboxd/plan';
	import { cn } from '$lib/utils';

	let { films, class: className }: { films: PreviewFilm[]; class?: string } = $props();

	/** Stored poster URLs are w500; thumbnails only need w92. */
	function thumb(url: string) {
		return url.replace('/t/p/w500/', '/t/p/w92/');
	}
</script>

{#if films.length > 0}
	<ul class={cn('flex gap-1', className)} aria-hidden="true">
		{#each films as film (`${film.creativeWorkType ?? 'movie'}:${film.tmdbId}`)}
			<li class="aspect-2/3 w-7 shrink-0 overflow-hidden rounded-sm bg-base-800">
				{#if film.posterUrl}
					<img
						src={thumb(film.posterUrl)}
						alt=""
						title={film.title}
						loading="lazy"
						class="size-full object-cover"
					/>
				{/if}
			</li>
		{/each}
	</ul>
{/if}
