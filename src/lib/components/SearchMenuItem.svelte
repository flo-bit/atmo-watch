<script lang="ts">
	import { page } from '$app/state';
	import { Modal, Icon, IconButton } from '@atmo-dev/kit';
	import { Search, X } from '@sketchyicons/svelte';
	import MenuItem from './MenuItem.svelte';
	import SearchCommand from './SearchCommand.svelte';

	let { variant = 'sidebar', onOpen }: { variant?: 'sidebar' | 'bottom'; onOpen?: () => void } =
		$props();
	let open = $state(false);
	// The visible height on phones, so results end above the on-screen keyboard.
	let viewportHeight = $state<number | null>(null);

	$effect(() => {
		if (page.url.pathname) open = false;
	});

	$effect(() => {
		const viewport = window.visualViewport;
		if (!open || !viewport) return;
		const update = () => (viewportHeight = viewport.height);
		update();
		viewport.addEventListener('resize', update);
		return () => viewport.removeEventListener('resize', update);
	});

	function openSearch() {
		onOpen?.();
		open = true;
	}
</script>

<MenuItem label="Search" onclick={openSearch} {variant}>
	<Icon img={Search} class="size-5 shrink-0" />
</MenuItem>

<Modal
	bind:open
	title="Search movies and TV shows"
	style={viewportHeight ? `--search-height: ${viewportHeight}px` : undefined}
	class="inset-x-0 top-0 flex h-(--search-height,100dvh) max-h-none w-full max-w-none translate-x-0 translate-y-0 flex-col overflow-hidden rounded-none border-0 p-0 pt-[env(safe-area-inset-top)] sm:p-0 md:inset-x-auto md:top-[15vh] md:left-1/2 md:h-auto md:max-h-[70vh] md:max-w-xl md:-translate-x-1/2 md:rounded-panel md:border md:pt-0 dark:bg-base-950 [&>header]:hidden"
>
	<SearchCommand dialog autofocus={open} onNavigate={() => (open = false)}>
		{#snippet end()}
			<IconButton label="Close search" size="sm" class="-mr-2" onclick={() => (open = false)}>
				<Icon img={X} class="size-4.5" />
			</IconButton>
		{/snippet}
	</SearchCommand>
</Modal>
