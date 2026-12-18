<script lang="ts">
	import { Icon } from '@atmo-dev/kit';
	import { ExternalLink } from '@sketchyicons/svelte';
	import type { linkPreview } from './link-preview';

	let {
		link,
		compact = false
	}: { link: NonNullable<ReturnType<typeof linkPreview>>; compact?: boolean } = $props();
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -- validated external destination -->
<a
	href={link.href}
	target="_blank"
	rel="noopener noreferrer nofollow ugc"
	class="flex h-15 items-center gap-2.5 overflow-hidden rounded-lg border border-white/10 bg-white/5 pr-2.5 transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-300 {compact
		? 'absolute inset-x-4 bottom-12'
		: 'mt-2.5 max-w-md first:mt-0'}"
>
	{#if link.image}
		<img
			src={link.image}
			alt=""
			loading="lazy"
			referrerpolicy="no-referrer"
			class="size-15 shrink-0 object-cover"
		/>
	{/if}
	<span class="min-w-0 flex-1 text-xs" class:pl-2.5={!link.image}>
		<span class="block truncate" class:text-base-400={link.title}>{link.host}</span>
		{#if link.title}<span class="line-clamp-2 font-medium text-white">{link.title}</span>{/if}
	</span>
	<Icon img={ExternalLink} size={14} class="shrink-0 text-base-400" aria-hidden="true" />
</a>
<!-- eslint-enable svelte/no-navigation-without-resolve -->
