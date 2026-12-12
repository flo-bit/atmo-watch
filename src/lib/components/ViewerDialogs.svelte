<script lang="ts">
	import ReviewDialog from './ReviewDialog.svelte';
	import VideoDialog from './VideoDialog.svelte';
	import CreateListDialog from './CreateListDialog.svelte';
	import PosterSheet from './PosterSheet.svelte';

	let { did }: { did: string } = $props();
</script>

<ReviewDialog {did} />
<VideoDialog {did} />
<CreateListDialog {did} />
<PosterSheet />
