<script lang="ts">
	import { onNavigate } from '$app/navigation';
	import { navigating } from '$app/state';
	import './layout.css';
	import AppMenu from '$lib/components/AppMenu.svelte';
	import Footer from '$lib/components/Footer.svelte';
	import LoginDialog from '$lib/components/LoginDialog.svelte';
	import NavigationProgress from '$lib/components/NavigationProgress.svelte';
	import { isRepeatedClick } from '$lib/navigation';
	import { setViewer } from '$lib/sign-out';
	import { checkViewer } from '$lib/viewer';

	let { data, children } = $props();

	// Per viewer, in the browser only: posters show quick actions once hydrated.
	$effect.pre(() => setViewer(data.did ?? null));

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
<svelte:document
	onvisibilitychange={() => {
		if (!document.hidden) void checkViewer();
	}}
/>

<NavigationProgress active={Boolean(navigating.to)} />

<div class="flex min-h-dvh flex-col pb-20 md:pb-0">
	<div class="flex-1">
		{#key data.did}
			{@render children()}
		{/key}
	</div>
	<Footer />
</div>

<AppMenu did={data.did} avatarUrl={data.avatarUrl} />
<LoginDialog />
{#if data.did}
	<!-- These actions require a viewer. Load together on sign-in, not on the
	     first click: each dialog reads its existing open state on mount. -->
	{#await import('$lib/components/ViewerDialogs.svelte') then { default: ViewerDialogs }}
		{#key data.did}
			<ViewerDialogs did={data.did} />
		{/key}
	{:catch}
		<div
			role="alert"
			class="fixed inset-x-4 bottom-24 z-50 mx-auto w-fit rounded-lg bg-base-800 px-4 py-3 text-sm shadow-lg md:bottom-4"
		>
			Couldn’t load editing controls.
			<button
				type="button"
				class="ml-2 font-semibold underline"
				onclick={() => window.location.reload()}>Reload page</button
			>
		</div>
	{/await}
{/if}
