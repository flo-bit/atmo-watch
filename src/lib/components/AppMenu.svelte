<script lang="ts">
	import { page } from '$app/state';
	import { isOwnProfile } from '$lib/navigation';
	import { Icon } from '@atmo-dev/kit';
	import { House, Settings, UserRound } from '@sketchyicons/svelte';
	import AccountMenuItem from './AccountMenuItem.svelte';
	import MenuItem from './MenuItem.svelte';
	import SearchMenuItem from './SearchMenuItem.svelte';

	let { did, avatarUrl }: { did: string | null; avatarUrl?: string } = $props();
	let onOwnProfile = $derived(isOwnProfile(page, did));
</script>

{#snippet homeIcon()}
	<Icon img={House} class="size-5 shrink-0" />
{/snippet}

{#snippet profileItem(variant: 'sidebar' | 'bottom')}
	{#if did}
		<MenuItem href={`/profile/${did}`} label="Profile" active={onOwnProfile} {variant}>
			<Icon img={UserRound} class="size-5 shrink-0" />
		</MenuItem>
	{/if}
{/snippet}

{#snippet settingsItem(variant: 'sidebar' | 'bottom')}
	{#if did}
		<MenuItem
			href="/settings"
			label="Settings"
			active={page.url.pathname === '/settings'}
			{variant}
			class={variant === 'sidebar' ? 'md:mt-auto' : undefined}
		>
			<Icon img={Settings} class="size-5 shrink-0" />
		</MenuItem>
	{/if}
{/snippet}

<aside
	class="fixed top-2 bottom-2 left-0 z-40 hidden w-[4.5rem] py-2 md:block"
	aria-label="Main navigation"
>
	<nav class="flex h-full flex-col items-center justify-start gap-2">
		<MenuItem href="/" label="Home" active={page.url.pathname === '/'}>
			{@render homeIcon()}
		</MenuItem>

		<SearchMenuItem />
		{@render profileItem('sidebar')}
		{@render settingsItem('sidebar')}
		<AccountMenuItem {did} {avatarUrl} />
	</nav>
</aside>

<nav
	class={[
		'fixed inset-x-0 bottom-0 z-50 grid w-full gap-1 border-t border-white/10 bg-base-950/90 px-1 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] shadow-2xl shadow-black/40 backdrop-blur-xl md:hidden',
		did ? 'grid-cols-5' : 'grid-cols-3'
	]}
	aria-label="Main navigation"
>
	<MenuItem href="/" label="Home" active={page.url.pathname === '/'} variant="bottom">
		{@render homeIcon()}
	</MenuItem>

	<SearchMenuItem variant="bottom" />
	{@render profileItem('bottom')}
	{@render settingsItem('bottom')}
	<AccountMenuItem {did} {avatarUrl} variant="bottom" />
</nav>
