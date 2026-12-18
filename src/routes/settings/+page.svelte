<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { onMount, untrack } from 'svelte';
	import { Button, SocialClientPicker } from '@atmo-dev/kit';
	import {
		PREFERRED_CLIENT_COLLECTION,
		PREFERRED_CLIENT_SCOPE,
		parsePreferredSocialClient,
		type PreferredSocialClient
	} from '@atmo-dev/kit/social';
	import { requestPermissions } from '@svelte-atproto/oauth/client';
	import Container from '$lib/components/Container.svelte';
	import { preferredClientCache } from '$lib/atproto/preferred-client.svelte';
	import { loginDialog } from '$lib/login.svelte';
	import { checkUnauthorized } from '$lib/viewer';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const DRAFT_KEY = 'watch:preferred-client-draft';
	const requirements = [
		{ type: 'repo', collection: PREFERRED_CLIENT_COLLECTION, action: 'create' },
		{ type: 'repo', collection: PREFERRED_CLIENT_COLLECTION, action: 'update' }
	] as const;
	const authErrors: Record<string, string> = {
		auth_denied: 'Saving wasn’t allowed. Your selection was not saved.',
		auth_failed: 'Could not allow saving. Try again.',
		permissions_missing: 'Saving wasn’t allowed. Your selection was not saved.'
	};

	// The layout remounts this page per viewer, so state never crosses accounts.
	const viewer = untrack(() => data.did);
	let saving = $state(false);
	let message = $state('');
	let saved = $state(false);
	// A failed action doesn't reload `data`, so remember a refused write here.
	let needsGrant = $state(false);
	// Restored once after returning from authorization. Never submitted for the user.
	let draft = $state<PreferredSocialClient | null>(null);
	onMount(() => {
		draft = takeDraft();
	});
	const shown = $derived(draft ?? data.preferredClient);
	// Shown until the next save attempt.
	let callbackError = $state<string | undefined>(
		untrack(() => authErrors[page.url.searchParams.get('error') ?? ''])
	);

	$effect(() => {
		const { did, preferredClient, loadFailed } = data;
		if (did && did === viewer && !loadFailed) {
			untrack(() => preferredClientCache.remember(did, preferredClient));
		}
	});

	function takeDraft(): PreferredSocialClient | null {
		if (typeof sessionStorage === 'undefined' || !viewer) return null;
		try {
			const raw = sessionStorage.getItem(DRAFT_KEY);
			sessionStorage.removeItem(DRAFT_KEY);
			const stored = raw ? JSON.parse(raw) : null;
			return stored?.did === viewer ? parsePreferredSocialClient(stored.value) : null;
		} catch {
			return null;
		}
	}

	async function authorize(value: PreferredSocialClient) {
		try {
			sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ did: viewer, value }));
		} catch {
			// The selection is short; losing it on return is acceptable.
		}
		try {
			await requestPermissions(PREFERRED_CLIENT_SCOPE, {
				requirements,
				returnTo: '/settings'
			});
			// Already granted: refresh, and let the user press Save again.
			needsGrant = false;
			draft = takeDraft() ?? value;
			await invalidateAll();
		} catch (cause) {
			takeDraft();
			checkUnauthorized(cause);
			message = 'Could not allow saving. Try again.';
		}
	}
</script>

<main class="min-h-dvh bg-base-950 pb-12 text-base-50">
	<Container class="px-4 pt-8 pb-16 sm:pt-12">
		<h1 class="text-2xl font-semibold tracking-tight">Settings</h1>

		{#if !data.did}
			<p class="mt-4 text-base-300">Log in to choose your preferred social app.</p>
			<Button class="mt-6" onclick={() => loginDialog.show()}>Log in</Button>
		{:else if data.loadFailed}
			<p class="mt-4 text-base-300" role="alert">Could not load your social app selection.</p>
			<Button class="mt-6" variant="secondary" onclick={() => invalidateAll()}>Try again</Button>
		{:else}
			<form
				class="mt-6 grid max-w-md gap-5"
				method="POST"
				use:enhance={({ formData, cancel }) => {
					message = '';
					callbackError = undefined;
					saved = false;
					if (!data.canSave || needsGrant) {
						cancel();
						const value = parsePreferredSocialClient({
							client: formData.get('client'),
							customUrl: formData.get('customUrl')
						});
						if (!value) {
							message = 'Enter a valid web address without a query or fragment.';
							return;
						}
						saving = true;
						void authorize(value).finally(() => (saving = false));
						return;
					}
					saving = true;
					return async ({ result, update }) => {
						try {
							if (result.type === 'success' && result.data?.did === viewer) {
								const value = parsePreferredSocialClient(result.data?.preferredClient);
								if (viewer && value) preferredClientCache.remember(viewer, value);
								draft = null;
								saved = true;
							} else if (result.type === 'failure') {
								if (result.status === 401) checkUnauthorized({ status: 401 });
								if (result.data?.permission) needsGrant = true;
								message = result.data?.permission
									? 'Press Save again to allow saving your selection.'
									: typeof result.data?.message === 'string'
										? result.data.message
										: 'Could not save your selection. Try again.';
							} else if (result.type === 'error') {
								message = 'Could not save your selection. Try again.';
							}
							// Reload the grant and record, but keep the user's form values.
							await update({ reset: false });
						} finally {
							saving = false;
						}
					};
				}}
			>
				<input type="hidden" name="viewer" value={viewer} />
				<SocialClientPicker value={shown} disabled={saving} />
				<p class="text-sm text-base-400">
					Links to posts and profiles open here. Your choice is public and shared with other apps.
				</p>
				<Button type="submit" disabled={saving} class="justify-self-start">
					{saving ? 'Saving…' : 'Save'}
				</Button>
				{#if message || callbackError}
					<p role="alert" class="text-sm text-base-200">{message || callbackError}</p>
				{:else if saved}
					<p role="status" class="text-sm text-base-400">Saved.</p>
				{:else if draft && data.canSave}
					<p role="status" class="text-sm text-base-400">Press Save to finish.</p>
				{/if}
			</form>
		{/if}
	</Container>
</main>
