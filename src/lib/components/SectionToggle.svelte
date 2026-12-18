<script lang="ts">
	import { Button } from '@atmo-dev/kit';

	let {
		expanded = $bindable(false),
		section,
		desktopOnly = false
	}: { expanded: boolean; section: string; desktopOnly?: boolean } = $props();
	const label = $derived(expanded ? 'Show less' : 'Show more');
</script>

<Button
	variant="secondary"
	size="sm"
	class={desktopOnly ? 'mt-5 hidden lg:inline-flex' : 'mt-5'}
	aria-expanded={expanded}
	aria-label={`${label}: ${section}`}
	onclick={() => (expanded = !expanded)}>{label}</Button
>
