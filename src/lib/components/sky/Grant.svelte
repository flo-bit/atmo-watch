<script lang="ts">
	import { Button } from '@atmo-dev/kit';
	import { requestPermissions } from '@svelte-atproto/oauth/client';
	import { readScopes } from '$lib/bluesky';
	// Only older sessions or accounts that declined read access need this upgrade.
	let busy = $state(false);
	let failed = $state(false);
	async function grant() {
		if (busy) return;
		busy = true;
		failed = false;
		try {
			await requestPermissions(readScopes, { returnTo: location.pathname + location.search });
			location.reload();
		} catch {
			failed = true;
		} finally {
			busy = false;
		}
	}
</script>

<Button size="sm" variant="link" loading={busy} onclick={grant}>View Bluesky reviews</Button>
{#if failed}<p role="alert">Could not get access. Try signing in again.</p>{/if}
