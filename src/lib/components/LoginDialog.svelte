<script lang="ts">
	import { page } from '$app/state';
	import { oauthLogin } from '$lib/atproto/oauth.remote';
	import { interactionScopes, socialScopes, watchScopes } from '$lib/atproto/login-scopes';
	import { loginDialog } from '$lib/login.svelte';
	import { LoginDialog, createActorSearch, type LoginPermission } from '@atmo-dev/kit';
	import { Clapperboard, MessageCircle } from '@sketchyicons/svelte';

	const searchActors = createActorSearch();
	const required: LoginPermission[] = [
		{
			id: 'watch',
			icon: Clapperboard,
			label: 'Your Watch account',
			description:
				'Manage your Watch activity, read Bluesky posts and save your preferred social app.',
			scopes: [...watchScopes, ...socialScopes],
			required: true
		}
	];
	const interact: LoginPermission = {
		id: 'interact',
		icon: MessageCircle,
		label: 'Interact with Bluesky posts (optional)',
		description: 'Like posts and publish replies from Watch.',
		scopes: interactionScopes,
		defaultSelected: true
	};

	$effect(() => {
		if (page.url.pathname) loginDialog.hide();
	});
</script>

<LoginDialog
	bind:open={loginDialog.open}
	{searchActors}
	persistRecentAccounts
	permissions={page.data.bluesky ? [...required, interact] : required}
	login={async (handle, _actor, options) => {
		const returnTo = page.url.pathname + page.url.search + page.url.hash;
		const { url } = await oauthLogin({
			handle: handle.trim(),
			returnTo,
			interact: options?.permissionIds.includes(interact.id) ?? false
		});
		window.location.assign(url);
		return true;
	}}
/>
