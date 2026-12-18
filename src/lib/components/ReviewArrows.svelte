<script lang="ts">
	import { Button, Icon } from '@atmo-dev/kit';
	import { ChevronLeft, ChevronRight } from '@sketchyicons/svelte';
	let { row, label }: { row?: HTMLElement; label: string } = $props();
	let previous = $state(false),
		next = $state(false);
	$effect(() => {
		const scroller = row;
		if (!scroller) {
			previous = next = false;
			return;
		}
		function update() {
			if (!scroller) return;
			previous = scroller.scrollLeft > 1;
			next = scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1;
		}
		const resize = new ResizeObserver(update);
		resize.observe(scroller);
		// Late reviews can change scrollWidth without resizing the viewport.
		const children = new MutationObserver(update);
		children.observe(scroller, { childList: true });
		scroller.addEventListener('scroll', update, { passive: true });
		return () => {
			resize.disconnect();
			children.disconnect();
			scroller.removeEventListener('scroll', update);
		};
	});
	function step(direction: number) {
		row?.scrollBy({
			left: direction * row.clientWidth,
			behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
		});
	}
</script>

{#if previous || next}
	<div class="hidden gap-1 sm:flex">
		<Button
			variant="ghost"
			size="icon"
			class="size-8"
			aria-label={`Previous ${label}`}
			disabled={!previous}
			onclick={() => step(-1)}><Icon img={ChevronLeft} size={16} /></Button
		>
		<Button
			variant="ghost"
			size="icon"
			class="size-8"
			aria-label={`Next ${label}`}
			disabled={!next}
			onclick={() => step(1)}><Icon img={ChevronRight} size={16} /></Button
		>
	</div>
{/if}
