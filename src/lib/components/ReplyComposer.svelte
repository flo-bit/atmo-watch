<script lang="ts">
	import { PostComposer } from '@atmo-dev/kit';

	let {
		text = '',
		autofocus = false,
		notice,
		limit,
		placeholder = 'Write a reply',
		submit = 'Reply',
		oncancel,
		onsubmit
	}: {
		text?: string;
		autofocus?: boolean;
		notice?: string;
		limit?: number;
		placeholder?: string;
		submit?: string;
		oncancel?: () => void;
		onsubmit: (text: string) => Promise<void>;
	} = $props();
</script>

<PostComposer
	layout="inline"
	{text}
	{autofocus}
	{notice}
	{oncancel}
	limits={limit ? { posts: 1, length: limit } : { posts: 1 }}
	labels={{ submit, placeholder }}
	features={{
		images: false,
		video: false,
		gifs: false,
		languages: false,
		interactions: false,
		contentWarnings: false,
		linkPreviews: false,
		drafts: false
	}}
	onsubmit={({ posts }) => onsubmit(posts[0].text)}
/>
