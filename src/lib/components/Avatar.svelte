<script lang="ts">
	import { Avatar } from '@atmo-dev/kit';

	let {
		src,
		alt = '',
		shape = 'circle',
		class: className = 'size-11'
	}: {
		src?: string;
		alt?: string;
		shape?: 'circle' | 'rounded';
		class?: string;
	} = $props();
</script>

<!-- Kit 0.56 omits the loaded image border. Preserve Watch's existing portrait dimensions. -->
<Avatar
	{src}
	name={alt}
	class={`${shape === 'rounded' ? 'relative h-auto rounded-ui border border-base-800 [&>img]:absolute [&>img]:inset-0' : ''} ${className}`}
/>
