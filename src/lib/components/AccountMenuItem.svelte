<script lang="ts">
	import { resolve } from '$app/paths';
	import { loginDialog } from '$lib/login.svelte';
	import { signOut } from '$lib/sign-out';
	import { AccountMenu, Icon } from '@atmo-dev/kit';
	import { UserRound } from '@sketchyicons/svelte';
	import MenuItem from './MenuItem.svelte';

	let {
		did,
		avatarUrl,
		variant = 'sidebar'
	}: {
		did: string | null;
		avatarUrl?: string;
		variant?: 'sidebar' | 'bottom';
	} = $props();
</script>

{#if did}
	<AccountMenu
		name="Account"
		avatar={avatarUrl}
		profileHref={resolve('/profile/[actor]', { actor: did })}
		onsignout={() => void signOut()}
		class={variant === 'sidebar'
			? 'size-10 rounded-lg bg-base-950/60 shadow-lg shadow-black/20 backdrop-blur-md md:mt-auto dark:hover:bg-base-950/80 dark:data-[state=open]:bg-base-950/80'
			: 'size-10 justify-self-center rounded-xl dark:hover:bg-white/10 dark:data-[state=open]:bg-white/10'}
	/>
{:else}
	<MenuItem
		label="Log in"
		onclick={() => loginDialog.show()}
		{variant}
		class={variant === 'sidebar' ? 'md:mt-auto' : undefined}
	>
		<Icon img={UserRound} class="size-5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
	</MenuItem>
{/if}
