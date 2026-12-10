<script lang="ts">
	import { onNavigate } from '$app/navigation';
	import { navigating } from '$app/state';
	import './layout.css';
	import AppMenu from '$lib/components/AppMenu.svelte';
	import Footer from '$lib/components/Footer.svelte';
	import LoginDialog from '$lib/components/LoginDialog.svelte';
	import ReviewDialog from '$lib/components/ReviewDialog.svelte';
	import VideoDialog from '$lib/components/VideoDialog.svelte';
	import CreateListDialog from '$lib/components/CreateListDialog.svelte';
	import PosterSheet from '$lib/components/PosterSheet.svelte';
	import NavigationProgress from '$lib/components/NavigationProgress.svelte';
	import { isRepeatedClick } from '$lib/navigation';
	import { posterStates } from '$lib/poster-state.svelte';

	let { data, children } = $props();

	// Per viewer, in the browser only: posters show quick actions once hydrated.
	$effect(() => posterStates.setViewer(data.did ?? null));

	// Runs before SvelteKit's own click handler, which skips prevented clicks.
	function keepLoading(event: MouseEvent) {
		if (isRepeatedClick(event, navigating.to?.url)) event.preventDefault();
	}

	onNavigate((navigation) => {
		if (
			!document.startViewTransition ||
			document.documentElement.dataset.mediaTransition !== 'true'
		) {
			return;
		}

		delete document.documentElement.dataset.mediaTransition;
		return new Promise<void>((resolve) => {
			document.startViewTransition(async () => {
				resolve();
				await navigation.complete;
			});
		});
	});
</script>

<svelte:window onclickcapture={keepLoading} />

<NavigationProgress active={Boolean(navigating.to)} />

<div class="flex min-h-dvh flex-col pb-20 md:pb-0">
	<div class="flex-1">
		{@render children()}
	</div>
	<Footer />
</div>

<AppMenu did={data.did} avatarUrl={data.avatarUrl} />
<LoginDialog />
<ReviewDialog />
<VideoDialog />
<CreateListDialog />
{#if data.did}
	<PosterSheet />
{/if}
