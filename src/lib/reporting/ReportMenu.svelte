<script lang="ts">
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { Icon, Menu, MenuItem, ReportDialog, type ReportSubmit } from '@atmo-dev/kit';
	import { Ellipsis } from '@sketchyicons/svelte';
	import { atmo } from '@atmo-dev/reporting';
	import { requestAccess, resume } from '@atmo-dev/reporting/client';
	import { requestPermissions } from '@svelte-atproto/oauth/client';
	import { REPORT_EMAIL } from '$lib/legal';
	import { loginDialog } from '$lib/login.svelte';
	import { route, type Content } from './routes';
	import { send } from './send';

	let { content }: { content: Content } = $props();
	const viewer = $derived(page.data?.did);
	const reporting = $derived(page.data?.reporting);
	const direct = $derived(reporting?.version === atmo.version);
	const action = $derived(route(content, viewer));
	const context = $derived(
		viewer && direct && action?.subject ? { viewer, subject: action.subject, target: atmo } : null
	);
	const identity = $derived(JSON.stringify([viewer, reporting?.version, content.uri, content.cid]));
	let open = $state(false);
	let button = $state<HTMLButtonElement>();

	$effect(() => {
		const current = identity;
		open = false;
		const attempt = untrack(() => (reporting?.granted ? context : null));
		if (attempt) {
			let mounted = true;
			void resume(attempt).then((matches) => {
				if (mounted && matches && identity === current) open = true;
			});
			return () => {
				mounted = false;
			};
		}
	});

	async function request() {
		if (!context) throw new Error('Unavailable');
		const current = identity;
		await requestAccess(context, (scope, options) => {
			if (!open || current !== identity) throw new Error('Changed');
			// Keep the public profile tab, but never arbitrary search parameters or drafts.
			const tab = new URL(location.href).searchParams.get('tab');
			if (tab === 'lists' || tab === 'reviews') {
				return requestPermissions(scope, {
					returnTo: options.returnTo.replace('#', `?tab=${tab}#`)
				});
			}
			return requestPermissions(scope, options);
		});
		// No navigation: another tab may have granted access. Never infer this from a resolved promise.
		await invalidateAll();
		if (!reporting?.granted || current !== identity) throw new Error('Unavailable');
	}

	const submit: ReportSubmit = (details) => {
		if (!open || !context || !reporting?.granted)
			return Promise.resolve({ message: 'Reload this page to report.' });
		return send(context, details);
	};
</script>

{#if action}
	{@const label = `More options for this ${action.kind}`}
	<Menu
		{label}
		align="end"
		onCloseAutoFocus={(event) => {
			if (open) event.preventDefault();
		}}
	>
		{#snippet trigger({ props })}
			<button
				{...props}
				bind:this={button}
				type="button"
				aria-label={label}
				class="-my-1.5 inline-grid size-8 shrink-0 place-items-center rounded-lg text-base-400 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-accent-400"
			>
				<Icon img={Ellipsis} class="size-5" aria-hidden="true" />
			</button>
		{/snippet}
		{#if action.kind === 'post'}
			<MenuItem href={action.url} target="_blank">Report on Bluesky</MenuItem>
		{:else}
			{#if direct}
				<MenuItem
					onselect={() => {
						button?.focus();
						open = true;
					}}>Report {action.kind}</MenuItem
				>
			{/if}
			<MenuItem
				href={`mailto:${REPORT_EMAIL}?subject=Content%20report&body=${encodeURIComponent(action.url)}`}
				>Report by email</MenuItem
			>
		{/if}
	</Menu>
	{#if open && direct && action.subject}
		{#key identity}
			<ReportDialog
				bind:open
				isLoggedIn={!!viewer}
				email={REPORT_EMAIL}
				subjectUrl={action.url}
				permission={{ granted: !!reporting?.granted, recipient: atmo.recipient, request }}
				onsignin={loginDialog.show}
				{submit}
			/>
		{/key}
	{/if}
{/if}
