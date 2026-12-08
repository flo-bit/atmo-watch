<script lang="ts">
	import { Icon } from '@atmo-dev/kit';
	import { Star } from '@sketchyicons/svelte';
	let {
		value = $bindable(0),
		onchange = () => {},
		disabled = false,
		starClass = 'size-9'
	}: {
		value?: number;
		onchange?: (value: number) => void;
		disabled?: boolean;
		/** Size of one star. */
		starClass?: string;
	} = $props();

	const uid = $props.id();
	let hoverValue = $derived(value);

	function select(score: number) {
		value = score;
		hoverValue = score;
		onchange(score);
	}

	function scoreLabel(score: number) {
		const stars = score / 2;
		return `${stars} out of 5 stars`;
	}
</script>

<fieldset class="w-fit" {disabled} onmouseleave={() => (hoverValue = value)}>
	<legend class="sr-only">Your rating</legend>

	<div class="flex items-center" role="radiogroup" aria-label="Your rating">
		{#each [1, 2, 3, 4, 5] as star (star)}
			{@const fullScore = star * 2}
			{@const fill = hoverValue >= fullScore ? 100 : hoverValue === fullScore - 1 ? 50 : 0}
			<span class={`rating-star relative block shrink-0 rounded-sm ${starClass}`}>
				<Icon
					img={Star}
					class="size-full text-base-400 [&_path]:fill-white/10"
					strokeWidth={1.25}
				/>

				{#if fill > 0}
					<span
						class="pointer-events-none absolute inset-y-0 left-0 overflow-hidden"
						style:width={`${fill}%`}
					>
						<Icon
							img={Star}
							class={`max-w-none text-accent-500 [&_path]:fill-current ${starClass}`}
						/>
					</span>
				{/if}

				{#each [fullScore - 1, fullScore] as score (score)}
					<input
						type="radio"
						name={`rating-${uid}`}
						value={score}
						checked={value === score}
						onchange={() => select(score)}
						onmouseenter={() => (hoverValue = score)}
						class={`absolute inset-y-0 z-10 m-0 h-full w-1/2 cursor-pointer appearance-none border-0 bg-transparent p-0 opacity-0 focus:ring-0 disabled:cursor-wait ${score % 2 === 1 ? 'left-0' : 'right-0'}`}
						aria-label={scoreLabel(score)}
					/>
				{/each}
			</span>
		{/each}
	</div>
</fieldset>

<style>
	.rating-star:has(input:focus-visible) {
		outline: 2px solid rgb(255 255 255 / 0.7);
		outline-offset: 1px;
	}
</style>
