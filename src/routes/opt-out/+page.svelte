<svelte:head>
	<title>Opt out of Bluesky review discovery | atmo.watch</title>
</svelte:head>

<main class="mx-auto max-w-2xl px-4 pt-8 pb-16 text-base-50 sm:pt-12">
	<h1 class="text-2xl font-semibold tracking-tight">Opt out of Bluesky review discovery</h1>
	<p class="mt-4 leading-relaxed text-base-300">
		atmo.watch uses AI to find movie reviews in public Bluesky posts. To opt out, choose either
		option:
	</p>
	<ul class="mt-4 list-disc space-y-3 pl-5 leading-relaxed text-base-300">
		<li>
			Block <a
				class="text-accent-300 underline underline-offset-4"
				href="https://bsky.app/profile/atmo.watch">@atmo.watch on Bluesky</a
			>.
		</li>
		<li>
			In a supported client like <a
				class="text-accent-300 underline underline-offset-4"
				href="https://blacksky.community/">Blacksky</a
			>, set <strong>Inference</strong> to <strong>Disallow</strong> in your AI preferences.
		</li>
	</ul>
	<p class="mt-6 leading-relaxed text-base-300">
		Once we detect either choice, we stop analyzing your posts and remove our existing links to
		them. Your original posts stay on Bluesky. AI preferences refresh about once an hour.
	</p>
</main>
