<div aria-hidden="true" class="mt-10 border-t border-white/10 pt-6">
	<div class="flex h-8.5 items-center">
		<div class="h-5 w-28 rounded bg-white/10"></div>
	</div>
	<div class="mt-4 flex gap-3 overflow-hidden pb-3">
		{#each [1, 2, 3] as card (card)}
			<div
				class="h-[16.875rem] w-[82vw] max-w-sm shrink-0 rounded-xl border border-white/10 bg-black/25 p-4 lg:w-[calc((100%-1.5rem)/3)] lg:max-w-none"
			>
				<div class="h-7 w-2/5 rounded bg-white/10"></div>
				<div class="mt-6 h-3 rounded bg-white/5"></div>
				<div class="mt-3 h-3 w-3/4 rounded bg-white/5"></div>
			</div>
		{/each}
	</div>
</div>
