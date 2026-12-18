<script lang="ts">
	import { handleLabel, type ReviewCardModel } from '@atmo-dev/kit/watch-data';
	import { invalidateAll } from '$app/navigation';
	import { isCanonicalResourceUri, parseCanonicalResourceUri } from '@atcute/lexicons';
	import { createReviewComment } from '$lib/comment-write.remote';
	import type { ReviewCommentModel } from '$lib/types';
	import ReplyComposer from './ReplyComposer.svelte';

	let {
		reviewUri,
		parent = null,
		viewerDid,
		viewerAvatarUrl,
		autofocus = false,
		onCreated,
		onCancel
	}: {
		reviewUri: ReviewCardModel['uri'];
		parent?: ReviewCommentModel | null;
		viewerDid: string;
		viewerAvatarUrl?: string;
		autofocus?: boolean;
		onCreated: (comment: ReviewCommentModel) => void;
		onCancel?: () => void;
	} = $props();

	function replyRoot(comment: ReviewCommentModel) {
		const rootUri = comment.rootUri;
		if (
			rootUri &&
			isCanonicalResourceUri(rootUri) &&
			parseCanonicalResourceUri(rootUri).collection === 'social.popfeed.feed.comment'
		) {
			return rootUri;
		}
		return comment.uri;
	}

	async function postComment(text: string) {
		// Kit counts graphemes, while the native comment endpoint counts UTF-16 units.
		if (text.trim().length > 1000)
			throw new Error('Comment is too long. Shorten it and try again.');
		const result = await createReviewComment({
			reviewUri,
			...(parent ? { parentUri: parent.uri, rootUri: replyRoot(parent) } : {}),
			text
		});
		onCreated({
			uri: result.uri,
			author: { did: viewerDid, handle: viewerDid, avatarUrl: viewerAvatarUrl },
			text: result.text,
			createdAt: result.createdAt,
			parentUri: result.parentUri,
			rootUri: result.rootUri
		});
		void invalidateAll();
	}
</script>

<ReplyComposer
	{autofocus}
	limit={1000}
	placeholder={parent ? `Reply to ${handleLabel(parent.author.handle)}` : 'Add a comment'}
	submit={parent ? 'Reply' : 'Comment'}
	oncancel={onCancel}
	onsubmit={postComment}
/>
