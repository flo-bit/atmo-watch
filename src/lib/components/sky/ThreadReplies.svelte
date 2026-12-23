<script lang="ts">
	import { NestedComments, PostContent, type PostData } from '@atmo-dev/kit';
	import { SvelteMap } from 'svelte/reactivity';
	import { preferredClient } from '$lib/atproto/preferred-client.svelte';
	import { spoilerWarning } from '$lib/bluesky';
	import SpoilerCover from './SpoilerCover.svelte';
	import ReportMenu from '$lib/reporting/ReportMenu.svelte';
	let { replies }: { replies: PostData[] } = $props();
	const revealed = new SvelteMap<string, string | PostData>();
	type Reply = PostData & { reveal?: () => void; replies: Reply[] };
	// Kit renders descendants separately from the content snippet. Prune the
	// branch itself so a response cannot give away a still-hidden parent.
	function branch(post: PostData & { cid?: string }): Reply {
		const revision = post.cid ?? post;
		if (revealed.get(post.uri) !== revision && spoilerWarning(post))
			return {
				...post,
				text: '',
				facets: undefined,
				embeds: undefined,
				replies: [],
				reveal: () => revealed.set(post.uri, revision)
			};
		return { ...post, replies: (post.replies ?? []).map(branch) };
	}
	const comments = $derived(replies.map(branch));
</script>

<NestedComments {comments} socialClient={preferredClient.current}>
	{#snippet content(reply)}
		<SpoilerCover reply hidden={!!reply.reveal} reveal={() => reply.reveal?.()}
			><PostContent
				post={reply}
				socialClient={preferredClient.current}
				linkEmbeds={false}
			/></SpoilerCover
		>
	{/snippet}
	{#snippet actions(reply)}<ReportMenu content={reply} />{/snippet}
</NestedComments>
