<script lang="ts">
	import { Modal } from '@atmo-dev/kit';
	import Conversation from './Conversation.svelte';
	let { uri, viewer }: { uri: string; viewer: string | null } = $props();
	let open = $state(true);
	function close(value: boolean) {
		open = value;
		if (!value) history.back();
	}
</script>

<Modal
	bind:open={() => open, close}
	title="Bluesky conversation"
	class="max-w-2xl p-5 sm:p-5 dark:bg-base-950 [&>article>a[aria-label]]:right-8 [&>header]:absolute [&>header]:top-5 [&>header]:right-5 [&>header]:z-10 [&>header]:mb-0 [&>header>div]:sr-only"
>
	<Conversation {uri} {viewer} />
</Modal>
