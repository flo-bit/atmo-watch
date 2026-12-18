import { beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import SkyCard from './SkyCard.svelte';
import { linkPreview } from './link-preview';
import { likeScope, replyScope, spoilerWarning } from '$lib/bluesky';
import { render } from 'vitest-browser-svelte';
import MoviePosts from './MoviePosts.svelte';
import MixedReviews from './MixedReviews.svelte';
import Conversation from './Conversation.svelte';
import { fixture, sampleThread } from './fixture';
const client = vi.hoisted(() => ({ current: null as { client: 'blacksky' } | null }));
vi.mock('$lib/atproto/preferred-client.svelte', () => ({ preferredClient: client }));
const mocks = vi.hoisted(() => ({ loadPosts: vi.fn(), loadThread: vi.fn(), interact: vi.fn() }));
const actions = vi.hoisted(() => ({
	requestPermissions: vi.fn(),
	show: vi.fn(),
	goto: vi.fn(),
	pushState: vi.fn()
}));
vi.mock('@svelte-atproto/oauth/client', () => ({ requestPermissions: actions.requestPermissions }));
vi.mock('$lib/login.svelte', () => ({ loginDialog: { show: actions.show } }));
vi.mock('$app/navigation', () => ({
	goto: actions.goto,
	pushState: actions.pushState,
	invalidateAll: vi.fn()
}));
vi.mock('$app/state', () => ({ page: { data: { did: null } } }));
vi.mock('$lib/bluesky.remote', () => mocks);
vi.mock('$lib/review-interactions.remote', () => ({ likeReview: vi.fn(), unlikeReview: vi.fn() }));
const viewer = 'did:plc:viewer';
beforeEach(() => {
	vi.resetAllMocks();
	client.current = null;
	mocks.loadPosts.mockResolvedValue({
		reviews: [1, 2, 3, 4].map(fixture),
		cursor: null,
		critics: true,
		sentiment: { positive: 10, mixed: 3, negative: 2 }
	});
});
it('uses explicit source warnings but not promises of a spoiler-free review', () => {
	for (const text of [
		'Spoiler alert: final act',
		'CW: spoilers',
		'⚠️ SPOILERS for this movie',
		'Some thoughts (spoilers)',
		'Contains major spoilers',
		'Film review\n#spoilers',
		'Spoiler warning',
		'Twist ahead. SPOILERS!'
	])
		expect(spoilerWarning({ ...fixture().post, text }), text).toBe(true);
	for (const text of [
		'Spoiler-free review',
		'No spoilers!',
		'No major spoilers ahead.',
		'Spoiler free',
		'non-spoiler review',
		'#SpoilerFree',
		'Without spoilers: watch it.',
		'I avoid spoilers.'
	])
		expect(spoilerWarning({ ...fixture().post, text }), text).toBe(false);
	expect(
		spoilerWarning({
			...fixture().post,
			embeds: [{ type: 'quote', post: { ...fixture(2).post, text: 'Spoilers ahead' } }]
		})
	).toBe(true);
	expect(
		spoilerWarning({
			...fixture().post,
			embeds: [{ type: 'images', images: [{ alt: 'SPOILERS: final scene', src: '/image' }] }]
		})
	).toBe(true);
});
it('keeps hidden media, quotes and links out of the DOM and resets a keyboard reveal on new data', async () => {
	const review = { ...fixture(), containsSpoilers: true };
	review.post.text = 'SECRET plot detail';
	review.post.embeds = [
		{ type: 'quote', post: { ...fixture(2).post, text: 'SECRET quote' } },
		{ type: 'external', uri: 'https://example.invalid/SECRET', title: 'SECRET preview' },
		{ type: 'images', images: [{ src: '/favicon.svg', alt: 'SECRET image' }] }
	];
	const { rerender } = render(SkyCard, { review });
	const button = page.getByRole('button', { name: 'Show review' });
	await expect.element(button).toBeVisible();
	expect(document.body.innerHTML).not.toContain('SECRET');
	await expect.element(page.getByText('Sam Rivera')).toBeVisible();
	await expect.element(page.getByText('31 likes')).toBeVisible();
	expect(document.querySelector('a[href="/movie/603"]')).not.toBeNull();
	button.element().focus();
	await userEvent.keyboard('{Enter}');
	await expect.element(page.getByText('SECRET plot detail')).toBeVisible();
	await expect.element(page.getByRole('group', { name: 'Review' })).toHaveFocus();
	await expect.element(page.getByText('SECRET quote')).toBeVisible();
	await rerender({ review: { ...review, post: { ...review.post, text: 'SECRET updated post' } } });
	await expect.element(button).toBeVisible();
	expect(document.body.innerHTML).not.toContain('SECRET');
});
it('does not render a covered thread or a warning reply subtree before the respective reveals', async () => {
	const initial = sampleThread();
	initial.review.containsSpoilers = true;
	const reply = initial.review.post.replies![0];
	reply.text = 'Spoilers ahead: SECRET twist';
	reply.replies = [{ ...fixture(4).post, text: 'SECRET response' }];
	const { rerender } = render(Conversation, { viewer: null, uri: initial.review.uri, initial });
	await expect.element(page.getByRole('link', { name: 'Open on Bluesky' })).toBeVisible();
	expect(document.body.innerHTML).not.toContain('SECRET');
	expect(document.querySelector('[data-slot=comments]')).toBeNull();
	await page.getByRole('button', { name: 'Show review' }).click();
	await expect.element(page.getByRole('button', { name: 'Show reply' })).toBeVisible();
	expect(document.body.innerHTML).not.toContain('SECRET');
	page.getByRole('button', { name: 'Show reply' }).element().focus();
	await userEvent.keyboard('{Space}');
	await vi.waitFor(() => expect(document.activeElement?.textContent).toContain('SECRET twist'));
	await expect.element(page.getByText('SECRET response')).toBeVisible();
	await rerender({ initial: { ...structuredClone(initial), cid: 'new revision' } });
	await expect.element(page.getByRole('button', { name: 'Show review' })).toBeVisible();
	await page.getByRole('button', { name: 'Show review' }).click();
	expect(document.body.innerHTML).not.toContain('SECRET');
});
it('keeps reveals across a mocked reply refresh only for matching revisions and viewer', async () => {
	const initial = sampleThread();
	initial.review.containsSpoilers = true;
	const reply = {
		...initial.review.post.replies![0],
		cid: 'reply-1',
		text: 'Spoiler: protected response'
	};
	initial.review.post.replies = [reply];
	const { rerender } = render(Conversation, { viewer, uri: initial.review.uri, initial });
	const reveal = page.getByRole('button', { name: 'Show review' });
	const like = page.getByRole('button', { name: 'Like on Bluesky' });
	await expect.element(reveal).toBeVisible();
	await expect.element(page.getByRole('link', { name: 'Open on Bluesky' })).toBeVisible();
	await expect.element(page.getByText('31 likes')).toBeVisible();
	expect(like.all()).toHaveLength(0);
	expect(document.querySelector('[contenteditable=true]')).toBeNull();
	reveal.element().focus();
	await userEvent.keyboard('{Enter}');
	await expect.element(like).toBeVisible();
	await expect.element(page.getByRole('group', { name: 'Review' })).toHaveFocus();
	await page.getByRole('button', { name: 'Show reply' }).click();
	const refreshed = structuredClone(initial);
	refreshed.review.post.replies!.push({ ...fixture(4).post, text: 'A new reply' });
	mocks.loadThread.mockResolvedValueOnce(refreshed);
	const editor = page.getByRole('textbox');
	await expect.element(editor).toBeVisible();
	await editor.click();
	await userEvent.keyboard('A new reply');
	await page.getByRole('button', { name: 'Reply', exact: true }).click();
	await expect.element(page.getByText('Reply published on Bluesky.')).toBeVisible();
	expect(mocks.interact).toHaveBeenCalledWith(
		expect.objectContaining({ viewer, action: 'reply', text: 'A new reply' })
	);
	await expect.element(page.getByText('A new reply', { exact: true })).toBeVisible();
	await expect.element(page.getByText('Spoiler: protected response')).toBeVisible();
	const edited = { ...reply, cid: 'reply-2', text: 'Spoilers: changed reply' };
	await rerender({
		initial: {
			...refreshed,
			review: { ...refreshed.review, post: { ...refreshed.review.post, replies: [edited] } }
		}
	});
	await expect.element(page.getByRole('button', { name: 'Show reply' })).toBeVisible();
	expect(document.body.innerHTML).not.toContain('changed reply');
	await rerender({ viewer: 'did:plc:different' });
	await expect.element(reveal).toBeVisible();
	expect(like.all()).toHaveLength(0);
	await reveal.click();
	const next = sampleThread(2);
	next.review.containsSpoilers = true;
	await rerender({ uri: next.review.uri, initial: next });
	await expect.element(reveal).toBeVisible();
	expect(mocks.interact).toHaveBeenCalledOnce();
});
it('covers older warning posts in the movie feed without hiding sentiment or engagement', async () => {
	const review = fixture();
	review.post.text = 'Spoilers: SECRET outcome';
	mocks.loadPosts.mockResolvedValueOnce({
		reviews: [review],
		cursor: null,
		critics: true,
		sentiment: { positive: 10, mixed: 3, negative: 2 }
	});
	render(MoviePosts, { viewer: null, movieId: 603 });
	await expect.element(page.getByText('This review may contain spoilers')).toBeVisible();
	expect(document.body.innerHTML).not.toContain('SECRET');
	await page.getByRole('button', { name: 'Show all' }).click();
	await expect.element(page.getByRole('button', { name: 'Show review' })).toBeVisible();
	expect(document.body.innerHTML).not.toContain('SECRET');
	await expect.element(page.getByText('31 likes')).toBeVisible();
	await page.getByRole('button', { name: '67% positive' }).click();
	await expect
		.element(
			page.getByText(
				/Estimated sentiment from a sample of 15 posts: 10 positive, 3\s+mixed, 2 negative/
			)
		)
		.toBeVisible();
});
it('uses compact Watch cards linked to Bluesky without ratings or native writes, then pages the expanded feed', async () => {
	mocks.loadPosts
		.mockResolvedValueOnce({ reviews: [1, 2, 3, 4].map(fixture), cursor: 'older', critics: true })
		.mockResolvedValueOnce({ reviews: [fixture(5)], cursor: null, critics: true });
	render(MoviePosts, { viewer: null, movieId: 603 });
	await expect.element(page.getByText('Sam Rivera')).toBeVisible();
	expect(mocks.loadPosts).toHaveBeenCalledWith(expect.objectContaining({ sort: 'popular' }));
	expect(document.querySelectorAll('[aria-label="Bluesky reviews"] article')).toHaveLength(4);
	expect(document.body.textContent).not.toContain('The Matrix');
	expect(document.querySelector('a[href="/bluesky/did:plc:user1/row1"]')).not.toBeNull();
	expect(document.querySelector('a[href*="/review/"]')).toBeNull();
	expect(page.getByRole('button', { name: /Like this review/ }).all()).toHaveLength(0);
	expect(document.querySelector('[aria-label*="stars"]')).toBeNull();
	await page.getByRole('button', { name: 'Show all' }).click();
	await expect.element(page.getByText('Lou Ahmed')).toBeVisible();
	expect(document.querySelector('[aria-label="Bluesky reviews"]')).toBeNull();
	await page.getByRole('button', { name: 'Show more posts' }).click();
	await expect.element(page.getByText('Lee Park')).toBeVisible();
	expect(mocks.loadPosts).toHaveBeenLastCalledWith(
		expect.objectContaining({ cursor: 'older', sort: 'popular' })
	);
	await page.getByRole('button', { name: 'Show less' }).click();
	expect(document.querySelectorAll('[aria-label="Bluesky reviews"] article')).toHaveLength(5);
	expect(mocks.interact).not.toHaveBeenCalled();
});
it('keeps an external preview separate from Kit card clicks, including modifier clicks', async () => {
	const review = fixture();
	const uri = 'https://boxd.it/hQYO05';
	review.post.text = 'Beautiful framing.\n\nboxd.it/hQYO05';
	review.post.embeds = [{ type: 'external', uri, title: 'A review of Fjord' }];
	const { rerender } = render(SkyCard, { review, compact: true });
	const preview = page.getByRole('link', { name: /Letterboxd.*A review of Fjord/ });
	await expect.element(preview).toHaveAttribute('href', uri);
	await expect.element(preview).toHaveAttribute('target', '_blank');
	expect(preview.element().getAttribute('rel')).toContain('noopener noreferrer');
	expect(document.body.textContent).not.toContain('boxd.it/');
	const text = page.getByText('Beautiful framing.').element() as HTMLElement;
	expect(text.closest('[data-sveltekit-preload-data="off"]')).not.toBeNull();
	const open = vi.spyOn(window, 'open').mockReturnValue(null);
	try {
		preview.element().addEventListener('click', (e) => e.preventDefault(), { once: true });
		await preview.click();
		expect(open).not.toHaveBeenCalled();
		text.dispatchEvent(new MouseEvent('click', { ctrlKey: true, cancelable: true, bubbles: true }));
		expect(open).toHaveBeenCalledWith(
			'/bluesky/did:plc:user1/row1',
			'_blank',
			'noopener,noreferrer'
		);
		expect(actions.pushState).not.toHaveBeenCalled();
		text.click();
		expect(actions.goto).toHaveBeenCalledWith('/bluesky/did:plc:user1/row1');
		expect(actions.pushState).not.toHaveBeenCalled();
	} finally {
		open.mockRestore();
	}
	await rerender({ compact: false });
	expect(document.querySelectorAll(`a[href="${uri}"]`)).toHaveLength(1);
});
it('shows a real Letterboxd facet without an embed and retains Kit links in full and mixed posts', async () => {
	const review = fixture();
	const uri = 'https://letterboxd.com/user/film/fjord-2026/';
	const intro = '🎥 Read ';
	review.post.text = intro + 'my review';
	const bytes = (text: string) => new TextEncoder().encode(text).length;
	review.post.facets = [
		{
			index: { byteStart: bytes(intro), byteEnd: bytes(review.post.text) },
			features: [{ $type: 'app.bsky.richtext.facet#link', uri }]
		}
	];
	const { rerender } = render(SkyCard, { review, compact: true });
	await expect.element(page.getByRole('link', { name: 'Letterboxd' })).toHaveAttribute('href', uri);
	await expect.element(page.getByText('🎥 Read my review')).toBeVisible();
	for (const full of [false, true]) {
		await rerender({ compact: false, full });
		await expect
			.element(page.getByRole('link', { name: 'my review' }))
			.toHaveAttribute('href', uri);
		expect(document.querySelectorAll(`a[href="${uri}"]`)).toHaveLength(1);
	}
	review.post.facets[0].index.byteStart = 1;
	expect(linkPreview(review.post)).toBeUndefined();
});
it('never mounts spoiler preview metadata or untrusted thumbnails and labels only real hosts', () => {
	const review = fixture();
	const image = 'https://cdn.bsky.app/img/feed_thumbnail/plain/SECRET';
	const embed = {
		type: 'external' as const,
		uri: 'https://boxd.it/SECRET',
		title: 'Spoiler alert: SECRET',
		image
	};
	review.post.embeds = [embed];
	render(SkyCard, { review, compact: true });
	expect(document.body.innerHTML).not.toContain('SECRET');
	expect(linkPreview(review.post)?.image).toBe(image);
	for (const uri of ['javascript:alert(1)', 'https://boxd.it@bad.example', 'data:,test'])
		expect(linkPreview({ ...review.post, embeds: [{ ...embed, uri }] })).toBeUndefined();
	const other = linkPreview({
		...review.post,
		embeds: [
			{
				...embed,
				uri: 'https://letterboxd.com.bad.example',
				image: 'https://cdn.bsky.app.bad.example/img/feed_thumbnail/plain/test'
			}
		]
	});
	expect(other?.host).toBe('letterboxd.com.bad.example');
	expect(other?.image).toBeUndefined();
});
it('restores the rendered sort when loading the new order fails', async () => {
	render(MoviePosts, { viewer, movieId: 603 });
	await expect.element(page.getByText('Sam Rivera')).toBeVisible();
	await expect.element(page.getByText('67% positive')).toBeVisible();
	mocks.loadPosts.mockRejectedValueOnce(new Error('offline'));
	const select = page.getByRole('combobox', { name: 'Sort Bluesky posts' });
	await expect.element(select).not.toBeInTheDocument();
	await page.getByRole('button', { name: 'Show all' }).click();
	await select.selectOptions('Newest');
	await expect.element(page.getByText('Could not load posts.')).toBeVisible();
	await expect.element(select).toHaveValue('friends');
	await expect.element(page.getByText('Sam Rivera')).toBeVisible();
});
it('uses viewer sort and remains hidden when empty', async () => {
	mocks.loadPosts.mockResolvedValue({ reviews: [], cursor: null, critics: false });
	render(MoviePosts, { viewer, movieId: 603 });
	await vi.waitFor(() =>
		expect(mocks.loadPosts).toHaveBeenCalledWith(expect.objectContaining({ sort: 'friends' }))
	);
	expect(document.body.textContent).not.toContain('On Bluesky');
});
it('renders Bluesky-only profiles, links movies and filters by source', async () => {
	mocks.loadPosts.mockResolvedValueOnce({ reviews: [fixture()], cursor: null, critics: true });
	render(MixedReviews, { viewer: null, actor: 'did:plc:user1' });
	await expect.element(page.getByText('31 likes')).toBeVisible();
	expect(page.getByText('Sam Rivera').all()).toHaveLength(0);
	expect(document.querySelector('article time')).not.toBeNull();
	expect(document.querySelector('a[href="/movie/603"]')).not.toBeNull();
	await page.getByRole('button', { name: 'Watch', exact: true }).click();
	await expect.element(page.getByText('No reviews yet.')).toBeVisible();
	await page.getByRole('button', { name: 'Bluesky', exact: true }).click();
	await expect.element(page.getByText('31 likes')).toBeVisible();
	expect(document.querySelector('article a[href^="/profile/"]')).toBeNull();
});
it('opens external posts, replies and hashtags in the viewer’s chosen app, not internal profiles', async () => {
	client.current = { client: 'blacksky' };
	const initial = sampleThread();
	initial.review.post.embeds = [{ type: 'quote', post: fixture(2).post }];
	initial.review.post.text = '#Film';
	initial.review.post.facets = [
		{
			index: { byteStart: 0, byteEnd: 5 },
			features: [{ $type: 'app.bsky.richtext.facet#tag', tag: 'Film' }]
		}
	];
	render(Conversation, { viewer, uri: initial.review.uri, initial });
	await expect
		.element(page.getByRole('link', { name: 'Open on Blacksky' }))
		.toHaveAttribute('href', 'https://blacksky.community/profile/did:plc:user1/post/row1');
	await expect
		.element(page.getByText('#Film'))
		.toHaveAttribute('href', 'https://blacksky.community/hashtag/Film');
	expect(
		document.querySelector('a[href="https://blacksky.community/profile/did:plc:user2/post/row2"]')
	).not.toBeNull();
	expect(
		document.querySelector('a[href="https://blacksky.community/profile/did:plc:user5/post/row5"]')
	).not.toBeNull();
	expect(document.querySelector('a[href="/profile/did:plc:user1?tab=reviews"]')).not.toBeNull();
});

it('shows moderated replies and explicit public composer; mocks the like', async () => {
	const initial = sampleThread();
	render(Conversation, { viewer, uri: initial.review.uri, initial });
	await expect.element(page.getByText('Public reply on Bluesky')).toBeVisible();
	await expect.element(page.getByText('The phone ringing', { exact: false })).toBeVisible();
	await page.getByRole('button', { name: 'Like on Bluesky' }).click();
	expect(mocks.interact).toHaveBeenCalledWith(expect.objectContaining({ viewer, action: 'like' }));
	await expect.element(page.getByRole('button', { name: 'Liked, 32 likes' })).toBeDisabled();
	expect(document.querySelector('article header')?.textContent).not.toContain('likes');
	expect(page.getByText('32 likes').all()).toHaveLength(1);
	expect(document.querySelector('article a[href="/movie/603"]')).toBeNull();
	expect(document.body.textContent).not.toContain('Reply (1)');
	await page.getByRole('button', { name: /Reply, 1 reply/ }).click();
	await expect.element(page.getByRole('textbox')).toHaveFocus();
});
it.each([false, true])(
	'routes counts and body clicks, but not a selection (movie: %s)',
	async (movie) => {
		const review = fixture();
		render(SkyCard, { review, movie });
		const body = page.getByRole('group', { name: 'Review' }).element() as HTMLElement;
		const permalink = page.getByRole('link', { name: /Conversation on Bluesky/ });
		await expect.element(permalink).toHaveAttribute('href', '/bluesky/did:plc:user1/row1');
		window.getSelection()!.selectAllChildren(body);
		body.click();
		window.getSelection()!.removeAllRanges();
		expect(actions.pushState).not.toHaveBeenCalled();
		body.click();
		permalink.element().focus();
		await userEvent.keyboard('{Enter}');
		expect(actions.pushState).toHaveBeenCalledTimes(movie ? 2 : 0);
		expect(actions.goto).toHaveBeenCalledTimes(movie ? 0 : 2);
	}
);
it.each([
	['Like on Bluesky', likeScope],
	['Reply', replyScope]
])('requests only the missing permission on %s and does not publish', async (name, scope) => {
	const initial = { ...sampleThread(), canLike: false, canReply: false };
	mocks.loadThread.mockResolvedValue(sampleThread());
	render(Conversation, { viewer, uri: initial.review.uri, initial });
	expect(actions.requestPermissions).not.toHaveBeenCalled();
	await page.getByRole('button', { name }).click();
	expect(actions.requestPermissions).toHaveBeenCalledExactlyOnceWith(scope, {
		returnTo: location.pathname + location.search
	});
	await expect.element(page.getByRole('textbox')).toBeVisible();
	expect(mocks.interact).not.toHaveBeenCalled();
});
it('restores an interrupted reply only on the matching account and revision without posting it', async () => {
	const initial = sampleThread();
	const uri = initial.review.uri;
	const key = `watch:reply:${JSON.stringify([viewer, uri, uri, initial.cid])}`;
	sessionStorage.setItem(key, 'Unsent reply');
	const { rerender } = render(Conversation, { viewer: 'did:plc:other', uri, initial });
	await expect.element(page.getByRole('textbox')).toBeVisible();
	expect(document.body.textContent).not.toContain('Unsent reply');
	await rerender({ viewer });
	await expect.element(page.getByRole('textbox')).toHaveTextContent('Unsent reply');
	expect(sessionStorage.getItem(key)).toBeNull();
	expect(mocks.interact).not.toHaveBeenCalled();
});
it('does not offer replies on a restricted thread', () => {
	const initial = { ...sampleThread(), replyDisabled: true, canReply: false };
	render(Conversation, { viewer, uri: initial.review.uri, initial });
	expect(page.getByRole('button', { name: 'Reply' }).all()).toHaveLength(0);
});
it('opens login on signed-out actions', async () => {
	const initial = sampleThread();
	render(Conversation, { viewer: null, uri: initial.review.uri, initial });
	await page.getByRole('button', { name: 'Like on Bluesky' }).click();
	await page.getByRole('button', { name: 'Reply' }).click();
	expect(actions.show).toHaveBeenCalledTimes(2);
	expect(actions.requestPermissions).not.toHaveBeenCalled();
	expect(document.body.textContent).not.toContain('Repost');
	expect(mocks.interact).not.toHaveBeenCalled();
});
