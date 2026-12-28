<script lang="ts">
	import { Avatar, Icon, PostContent } from '@atmo-dev/kit';
	import { socialClientInfo, socialPostUrl } from '@atmo-dev/kit/social';
	import { preferredClient } from '$lib/atproto/preferred-client.svelte';
	import { PosterPlaceholder } from '@atmo-dev/kit/watch';
	import ReviewCard from '$lib/components/ReviewCard.svelte';
	import ReportMenu from '$lib/reporting/ReportMenu.svelte';
	import { posterUrl, watchLinks, type ReviewCardModel } from '@atmo-dev/kit/watch-data';
	import { ExternalLink, Heart, MessageCircle } from '@sketchyicons/svelte';
	import { resolve } from '$app/paths';
	import { goto, pushState } from '$app/navigation';
	import { page } from '$app/state';
	import { formatDateTime, formatRelativeDateTime } from '$lib/dates';
	import { spoilerWarning, type SkyReview } from '$lib/bluesky';
	import type { Snippet } from 'svelte';
	import SpoilerCover from './SpoilerCover.svelte';
	import { linkPreview } from './link-preview';
	import SkyLink from './SkyLink.svelte';
	let {
		review,
		movie = false,
		compact = false,
		profile = false,
		full = false,
		revision,
		children
	}: {
		review: SkyReview;
		movie?: boolean;
		compact?: boolean;
		profile?: boolean;
		full?: boolean;
		revision?: string;
		children?: Snippet<[visible: boolean]>;
	} = $props();
	// Conversation revisions survive a refresh. Feed cards have no CID, so
	// replacing a hydrated card always requires a fresh reveal.
	const identity = $derived(revision ?? review);
	let revealed = $state.raw<string | SkyReview>();
	const hidden = $derived(
		revealed !== identity && (review.containsSpoilers === true || spoilerWarning(review.post))
	);
	const post = $derived(review.post);
	const author = $derived(post.author);
	const externalLabel = $derived(`Open on ${socialClientInfo(preferredClient.current).label}`);
	const movieUrl = $derived(
		resolve('/[kind]/[id]', { kind: 'movie', id: String(review.media.tmdbId) })
	);
	const profileUrl = $derived(`${resolve('/profile/[actor]', { actor: author.did })}?tab=reviews`);
	const image = $derived(posterUrl(review.media.poster, 'w342'));
	const href = $derived(
		resolve('/bluesky/[actor]/[rkey]', { actor: author.did, rkey: review.uri.split('/').at(-1)! })
	);
	const links = { ...watchLinks(''), review: () => href, profile: () => profileUrl };
	// Kit blurs rather than unmounts spoiler text. Supply only a generic placeholder
	// until the viewer explicitly reveals the full post in the conversation.
	const link = $derived(!full && !hidden ? linkPreview(post) : undefined);
	// Labeled facets without a card already work in PostContent. Keep them
	// inline; only replace a bare URL or a full-size external embed.
	const feedLink = $derived(link && (link.external || link.text !== post.text) ? link : undefined);
	const body = $derived(
		feedLink
			? {
					...post,
					text: feedLink.text,
					facets: feedLink.facets,
					embeds: post.embeds?.filter((embed) => embed !== feedLink.external)
				}
			: post
	);
	const preview = $derived<ReviewCardModel>({
		uri: review.uri,
		createdAt: review.createdAt,
		media: review.media.title
			? review.media
			: { ...review.media, title: `Movie ${review.media.tmdbId}` },
		author: {
			did: author.did,
			handle: author.handle,
			displayName: author.name === author.handle ? undefined : author.name,
			avatarUrl: author.avatar
		},
		text: hidden ? 'Spoilers' : (link?.text ?? post.text.trim()) || 'View post',
		containsSpoilers: hidden,
		rating: 0,
		isRevisit: false,
		likeCount: post.likeCount ?? 0,
		commentCount: post.replyCount ?? 0
	});
	function open() {
		if (movie)
			pushState(href, { conversation: { uri: review.uri, viewer: page.data.did ?? null } });
		else void goto(href);
	}
	function follow(e: MouseEvent) {
		if (e.defaultPrevented || e.button || e.ctrlKey || e.shiftKey || e.metaKey || e.altKey) return;
		e.preventDefault();
		open();
	}
	// Delegate only the non-interactive surface. The counts remain a native link.
	function postSurface(el: HTMLElement) {
		if (full) return;
		// Catch modifiers before Kit's card click. Kit handles ordinary compact
		// clicks itself, except for the comments permalink.
		const capture = compact;
		function click(e: MouseEvent) {
			if (e.defaultPrevented || e.altKey || window.getSelection()?.isCollapsed === false) return;
			const newTab = e.button === 1 || e.metaKey || e.ctrlKey || e.shiftKey;
			if (capture && !newTab) {
				if (e.target instanceof Element && e.target.closest('a')?.getAttribute('href') === href)
					follow(e);
				return;
			}
			if (
				e
					.composedPath()
					.some(
						(node) =>
							node instanceof Element &&
							node.matches(
								'a,button,input,textarea,select,summary,video,audio,iframe,[contenteditable],[role=button],[role=link]'
							)
					)
			)
				return;
			if (newTab && e.button !== 2) {
				e.preventDefault();
				window.open(href, '_blank', 'noopener,noreferrer');
			} else follow(e);
		}
		el.addEventListener('click', click, capture);
		el.addEventListener('auxclick', click, capture);
		return () => {
			el.removeEventListener('click', click, capture);
			el.removeEventListener('auxclick', click, capture);
		};
	}
</script>

{#snippet counts()}
	<span class="inline-flex items-center gap-1"
		><Icon img={Heart} class="size-3.5" aria-hidden="true" /><span aria-hidden="true"
			>{post.likeCount ?? 0}</span
		><span class="sr-only">{post.likeCount ?? 0} {post.likeCount === 1 ? 'like' : 'likes'}</span
		></span
	>
	<span class="inline-flex items-center gap-1"
		><Icon img={MessageCircle} class="size-3.5" aria-hidden="true" /><span aria-hidden="true"
			>{post.replyCount ?? 0}</span
		><span class="sr-only"
			>{post.replyCount ?? 0} {post.replyCount === 1 ? 'reply' : 'replies'}</span
		></span
	>
{/snippet}
{#if compact}
	<div
		class="relative flex min-h-[16.875rem] w-[82vw] max-w-sm shrink-0 snap-start lg:w-[calc((100%-1.5rem)/3)] lg:max-w-none"
		data-sveltekit-preload-data="off"
		{@attach postSurface}
	>
		<ReviewCard
			review={preview}
			compact
			showItem={!movie}
			{links}
			onopen={open}
			class={`min-w-0 flex-1 rounded-xl border border-white/10 bg-black/25 backdrop-blur-xl ${movie ? '' : 'home-review'} ${link ? '[&_p]:line-clamp-3' : ''}`}
		/>
		{#if link}
			<!-- In the bottom three text lines, above Kit's engagement row. Keep this
			     a sibling so the card's click handler never owns external navigation. -->
			<SkyLink {link} compact />
		{/if}
		{#if review.critic}<span
				class="pointer-events-none absolute right-4 bottom-4 text-xs text-accent-300">Critic</span
			>{/if}
	</div>
{:else}
	<article
		{@attach postSurface}
		class:cursor-pointer={!full}
		class:feed-review={!full}
		class="relative flex min-w-0 items-start gap-3 text-sm sm:gap-4"
	>
		{#if full}
			<!-- eslint-disable svelte/no-navigation-without-resolve -- external post -->
			<a
				href={socialPostUrl(post.uri, preferredClient.current) ?? post.href}
				target="_blank"
				rel="noopener noreferrer"
				title={externalLabel}
				aria-label={externalLabel}
				class="absolute -top-1 right-0 inline-grid size-9 place-items-center rounded-lg text-base-400 hover:text-white"
				><Icon img={ExternalLink} size={18} aria-hidden="true" /></a
			>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		{/if}
		{#if !movie}
			<a
				href={movieUrl}
				class="aspect-2/3 w-16 shrink-0 overflow-hidden rounded-md bg-base-900 sm:w-20"
			>
				{#if image}<img
						loading="lazy"
						src={image}
						alt={review.media.title}
						class="aspect-2/3 w-full rounded-md object-cover"
					/>
				{:else}<PosterPlaceholder
						title={review.media.title || `Movie ${review.media.tmdbId}`}
						year={review.media.year}
						class="p-1 text-[10px] leading-tight"
					/>{/if}
			</a>
		{/if}
		<div class="min-w-0 flex-1 space-y-3 [overflow-wrap:anywhere]">
			<header class:pr-20={full} class="min-w-0 space-y-1 text-xs text-base-400">
				{#if !movie}<a
						href={movieUrl}
						class="block text-sm font-semibold text-white hover:text-accent-300"
						>{review.media.title || `Movie ${review.media.tmdbId}`}
						<span class="font-normal text-base-400">{review.media.year ?? ''}</span></a
					>{/if}
				{#if !profile}
					<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved profile path plus a tab query -->
					<a href={profileUrl} class="group flex w-fit max-w-full items-center gap-2 text-sm">
						<Avatar
							name={author.name || author.handle}
							src={author.avatar}
							size={28}
							aria-hidden="true"
						/>
						<span class="min-w-0 truncate"
							><span class="font-semibold text-white group-hover:text-accent-300"
								>{author.name || author.handle}</span
							>
							{#if author.name && author.name !== author.handle}<span class="ml-1.5"
									>@{author.handle}</span
								>{/if}</span
						>
					</a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				{/if}
				<div class="flex flex-wrap items-center gap-2">
					<time datetime={review.createdAt} title={formatDateTime(review.createdAt) ?? undefined}
						>{formatRelativeDateTime(review.createdAt)}</time
					>
					{#if review.critic && !profile}<span class="text-accent-300">Critic</span>{/if}
					<ReportMenu content={post} />
				</div>
			</header>
			<SpoilerCover {hidden} reveal={() => (revealed = identity)}>
				<PostContent post={body} socialClient={preferredClient.current} linkEmbeds={false} />
				{#if feedLink}<SkyLink link={feedLink} />{/if}
			</SpoilerCover>
			{#if !full}<a
					{href}
					onclick={follow}
					data-sveltekit-preload-data="off"
					class="inline-flex flex-wrap items-center gap-x-3 gap-y-1 py-1 text-xs text-base-400 hover:text-white"
				>
					<span class="sr-only">Conversation on Bluesky, </span>
					{@render counts()}
				</a>{/if}
		</div>
	</article>
	{@render children?.(!hidden)}
{/if}

<style>
	.feed-review :global(a[href*='/hashtag/']:not(:hover)) {
		color: var(--base-400);
		text-decoration-color: var(--base-700);
	}
	/* Keep Kit's image buttons and lightbox. Only constrain the inline grid. */
	.feed-review :global(.grid:has(> button.cursor-zoom-in)) {
		max-height: 12rem;
		max-width: 22rem;
	}
	.feed-review :global(video) {
		max-height: 12rem;
	}
</style>
