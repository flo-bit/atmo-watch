<script lang="ts">
	/** A thin bar at the top while a page loads; only after `delay`, so quick loads don't flash. */
	let { active, delay = 150 }: { active: boolean; delay?: number } = $props();

	let visible = $state(false);

	$effect(() => {
		if (!active) {
			visible = false;
			return;
		}
		const timer = setTimeout(() => (visible = true), delay);
		return () => clearTimeout(timer);
	});
</script>

{#if visible}
	<div
		class="pointer-events-none fixed inset-x-0 top-0 z-[60] h-0.5 overflow-hidden"
		role="progressbar"
		aria-label="Loading page"
	>
		<div class="navigation-progress h-full bg-accent-500"></div>
	</div>
{/if}

<style>
	/* Fast at first, then slower and slower: it never claims to be done. */
	.navigation-progress {
		width: 90%;
		transform-origin: left;
		animation: navigation-progress 8s cubic-bezier(0.1, 0.8, 0.2, 1) forwards;
	}

	@keyframes navigation-progress {
		from {
			transform: scaleX(0);
		}
		to {
			transform: scaleX(1);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.navigation-progress {
			animation: none;
			width: 100%;
			opacity: 0.6;
		}
	}
</style>
