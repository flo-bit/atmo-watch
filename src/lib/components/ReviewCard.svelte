<script lang="ts">
	import type { ComponentProps } from 'svelte';
	import { ReviewCard } from '@atmo-dev/kit/watch';
	import ReportMenu from '$lib/reporting/ReportMenu.svelte';

	type Card = ComponentProps<typeof ReviewCard>;
	let props: Omit<Card, 'actions' | 'review'> & { review: Card['review'] & { cid?: string } } =
		$props();
</script>

<ReviewCard {...props}>
	{#snippet actions()}<ReportMenu content={props.review} />{/snippet}
</ReviewCard>
