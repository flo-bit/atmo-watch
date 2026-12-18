<script lang="ts">
	import { Button, Icon } from '@atmo-dev/kit';
	import ReplyComposer from '../ReplyComposer.svelte';
	import { requestPermissions } from '@svelte-atproto/oauth/client';
	import { Heart, MessageCircle } from '@sketchyicons/svelte';
	import ThreadReplies from './ThreadReplies.svelte';
	import { untrack } from 'svelte';
	import { loginDialog } from '$lib/login.svelte';
	import { interact, loadThread } from '$lib/bluesky.remote';
	import { likeScope, replyScope, type Conversation } from '$lib/bluesky';
	import Grant from './Grant.svelte';
	import SkyCard from './SkyCard.svelte';
	let {
		uri,
		viewer,
		initial
	}: { uri: string; viewer: string | null; initial?: Conversation | 'permission' } = $props();
	const request = $derived({ viewer, uri, initial });
	let shown = $derived<Conversation | 'permission' | null | undefined>(request.initial);
	let busy = $state(false),
		message = $state('');
	$effect(() => {
		const current = request;
		// Only changes to the request should reload, not the command's pending state.
		if (!current.initial) untrack(() => void refresh(current));
	});
	async function refresh(forRequest: typeof request) {
		const result = await loadThread({ uri: forRequest.uri, viewer: forRequest.viewer }).catch(
			() => null
		);
		if (request === forRequest) shown = result;
	}
	let composer = $state<HTMLDivElement>();
	const editor = () => composer?.querySelector<HTMLElement>('[contenteditable=true]');
	// Only a like upgrade can interrupt an already-authorized reply. Keep the
	// text in this tab for one return to this exact account and post revision.
	function takeDraft(revision: string) {
		if (typeof window === 'undefined') return '';
		try {
			const key = `watch:reply:${revision}`;
			const text = sessionStorage.getItem(key);
			sessionStorage.removeItem(key);
			return text ?? '';
		} catch {
			return '';
		}
	}
	async function authorize(scope: typeof likeScope | typeof replyScope, revision: string) {
		if (!viewer) return loginDialog.show();
		if (busy) return;
		const sentAs = request;
		busy = true;
		message = '';
		try {
			const draft = editor()?.innerText;
			if (draft?.trim()) sessionStorage.setItem(`watch:reply:${revision}`, draft);
			await requestPermissions(scope, { returnTo: location.pathname + location.search });
			// Already granted in another tab? Refresh controls, never replay the action.
			if (sentAs === request) await refresh(sentAs);
		} catch {
			if (sentAs === request) message = 'Could not request permission. Try again.';
		} finally {
			takeDraft(revision);
			busy = false;
		}
	}
	async function publish(action: 'like' | 'reply', text?: string) {
		if (busy && action === 'reply') throw new Error('Wait for the like to finish.');
		if (!shown || shown === 'permission' || !viewer || busy) return;
		const sentAs = request;
		busy = true;
		message = '';
		try {
			await interact({ action, viewer, uri, cid: shown.cid, text });
			if (sentAs !== request) return;
			if (action === 'like') {
				const { review } = shown;
				shown = {
					...shown,
					liked: true,
					review: {
						...review,
						post: { ...review.post, likeCount: (review.post.likeCount ?? 0) + 1 }
					}
				};
			} else {
				message = 'Reply published on Bluesky.';
				await refresh(sentAs);
			}
		} catch {
			if (sentAs !== request) return;
			message = 'Could not confirm publication. Check Bluesky before trying again.';
			if (action === 'reply') throw new Error(message);
		} finally {
			busy = false;
		}
	}
</script>

{#if shown === undefined}<p role="status">Loading conversation…</p>
{:else if shown === 'permission'}<Grant />
{:else if !shown}<p role="status">Conversation unavailable.</p>
{:else}
	{@const current = shown}
	{@const revision = JSON.stringify([viewer, uri, current.review.uri, current.cid])}
	{#key revision}
		<SkyCard review={current.review} {revision} full movie>
			{#snippet children(visible)}
				{@const likes = current.review.post.likeCount ?? 0}
				{@const replies = current.review.post.replyCount ?? 0}
				{@const canCompose = viewer && current.canReply && !current.replyDisabled}
				{#snippet heart()}
					<Icon
						img={Heart}
						size={17}
						class={current.liked ? '[&_path]:fill-current' : ''}
						aria-hidden="true"
					/>
					<span aria-hidden="true">{likes}</span><span class="sr-only"
						>{likes} {likes === 1 ? 'like' : 'likes'}</span
					>
				{/snippet}
				{#snippet comments()}
					<Icon img={MessageCircle} size={17} aria-hidden="true" />
					<span aria-hidden="true">{replies}</span><span class="sr-only"
						>{replies} {replies === 1 ? 'reply' : 'replies'}</span
					>
				{/snippet}
				<div class="my-4 flex items-center gap-2 text-sm text-base-400">
					{#if visible}
						<Button
							size="sm"
							variant="ghost"
							class={current.liked ? 'text-accent-300 disabled:opacity-100' : ''}
							disabled={busy || current.liked}
							aria-label={`${current.liked ? 'Liked' : 'Like on Bluesky'}, ${likes} ${likes === 1 ? 'like' : 'likes'}`}
							aria-pressed={current.liked}
							onclick={() =>
								viewer && current.canLike ? publish('like') : authorize(likeScope, revision)}
							>{@render heart()}</Button
						>
					{:else}<span class="inline-flex items-center gap-2 px-3">{@render heart()}</span>{/if}
					{#if visible && !current.replyDisabled}
						<Button
							size="sm"
							variant="ghost"
							disabled={busy}
							aria-label={`Reply, ${replies} ${replies === 1 ? 'reply' : 'replies'}`}
							onclick={() => (canCompose ? editor()?.focus() : authorize(replyScope, revision))}
							>{@render comments()}</Button
						>
					{:else}<span class="inline-flex items-center gap-2 px-3">{@render comments()}</span>{/if}
				</div>
				{#if visible && canCompose}
					<div bind:this={composer}>
						<ReplyComposer
							text={takeDraft(revision)}
							notice="Public reply on Bluesky"
							onsubmit={(text) => publish('reply', text)}
						/>
					</div>
				{/if}
				{#if message}<p role="status" class="my-2 text-sm">{message}</p>{/if}
				{#if visible && current.review.post.replies?.length}
					<div class="mt-5">
						<ThreadReplies replies={current.review.post.replies} />
					</div>
				{/if}
			{/snippet}
		</SkyCard>
	{/key}
{/if}
