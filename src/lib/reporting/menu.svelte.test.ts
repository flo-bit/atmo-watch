import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { atmo } from '@atmo-dev/reporting';
import { requestAccess, resume } from '@atmo-dev/reporting/client';
import ReportMenu from './ReportMenu.svelte';
import ReviewCard from '$lib/components/ReviewCard.svelte';

const actions = vi.hoisted(() => ({
	send: vi.fn(),
	request: vi.fn(),
	login: vi.fn(),
	invalidate: vi.fn(),
	data: { did: null as string | null, reporting: { granted: false, version: '' } }
}));
vi.mock('@atmo-dev/reporting', async (original) => {
	const lib = await original<typeof import('@atmo-dev/reporting')>();
	return { ...lib, atmo: lib.intake('did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', '@mods.example.com') };
});
vi.mock('./send', () => ({ send: actions.send }));
vi.mock('$app/navigation', () => ({ invalidateAll: actions.invalidate }));
vi.mock('$app/state', () => ({ page: { data: actions.data } }));
vi.mock('@svelte-atproto/oauth/client', () => ({ requestPermissions: actions.request }));
vi.mock('$lib/login.svelte', () => ({ loginDialog: { show: actions.login } }));

const viewer = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb';
const author = 'did:plc:cccccccccccccccccccccccc';
const cid = 'bafyreifgvhihgctpr5sx3fyxhzcnp53q6qkfz2wh6mtqeqw5vrs43oqtba';
const content = { uri: `at://${author}/social.popfeed.feed.review/abc`, cid };
const trigger = () => page.getByRole('button', { name: 'More options for this review' });
const button = (name: string) => page.getByRole('button', { name, exact: true });
const initial = location.href;
beforeEach(() => {
	vi.resetAllMocks();
	actions.data.did = viewer;
	actions.data.reporting = { granted: false, version: atmo.version };
});
afterEach(() => {
	sessionStorage.removeItem('atmo:report-return');
	history.replaceState(history.state, '', initial);
});

async function openReport() {
	await trigger().click();
	await page.getByRole('menuitem', { name: 'Report review' }).click();
}

it('offers a signed-out email and sign-in path without requesting access', async () => {
	actions.data.did = null;
	render(ReportMenu, { content });
	await openReport();
	await expect
		.element(page.getByRole('link', { name: 'reports@atmo.social' }))
		.toHaveAttribute('href', expect.stringContaining('mailto:reports@atmo.social?'));
	await button('Sign in').click();
	expect(actions.login).toHaveBeenCalledOnce();
	expect(actions.request).not.toHaveBeenCalled();
	expect(actions.send).not.toHaveBeenCalled();
});

it('uses a keyboard menu, names the recipient, waits for Continue and does not send on consent failure', async () => {
	actions.request.mockRejectedValue(new Error('private upstream text'));
	render(ReportMenu, { content });
	trigger().element().focus();
	await userEvent.keyboard('{Enter}');
	await expect.element(page.getByRole('menuitem', { name: 'Report by email' })).toBeVisible();
	await userEvent.keyboard('{Home}{Enter}');
	await expect.element(page.getByText(/private reports to @mods.example.com/)).toBeVisible();
	expect(actions.request).not.toHaveBeenCalled();
	await button('Cancel').click();
	await openReport();
	await button('Continue').click();
	await expect.element(page.getByRole('alert')).toHaveTextContent('Could not request permission');
	expect(actions.request).toHaveBeenCalledExactlyOnceWith(atmo.scope, {
		returnTo: expect.stringMatching(/#report-[\da-f-]{36}$/)
	});
	expect(document.body.textContent).not.toContain('private upstream text');
	expect(actions.send).not.toHaveBeenCalled();
});

it('preserves the displayed CID in a real Kit card, submits only on Send, and clears a retargeted draft', async () => {
	actions.data.reporting.granted = true;
	const review = {
		...content,
		author: { did: author, handle: 'author.example' },
		createdAt: '2026-01-01T00:00:00Z',
		media: {
			creativeWorkType: 'movie' as const,
			tmdbId: 1,
			title: 'Title',
			poster: null,
			year: null
		},
		text: 'Example',
		likeCount: 0,
		commentCount: 0,
		containsSpoilers: false,
		rating: 7,
		isRevisit: false
	};
	const { rerender } = render(ReviewCard, { review, showItem: false });
	await openReport();
	await expect.element(page.getByText(/privately to @mods.example.com/)).toBeVisible();
	await page.getByLabelText('Details (optional)').fill('private draft');
	await rerender({ review: { ...review, cid: cid.replace('ifg', 'icg') }, showItem: false });
	await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
	await rerender({ review, showItem: false });
	await openReport();
	await expect.element(page.getByLabelText('Details (optional)')).toHaveValue('');
	await page.getByLabelText('Details (optional)').fill('  only by choice  ');
	expect(actions.send).not.toHaveBeenCalled();
	await button('Send report').click();
	await expect.element(page.getByRole('status')).toHaveTextContent('Report submitted.');
	expect(actions.send).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({ viewer, subject: content }),
		{ reasonType: 'com.atproto.moderation.defs#reasonSpam', reason: 'only by choice' }
	);
	expect(actions.request).not.toHaveBeenCalled();
});

it('links to the canonical Bluesky post without an Atmo or email action', async () => {
	render(ReportMenu, { content: { uri: `at://${author}/app.bsky.feed.post/abc` } });
	await page.getByRole('button', { name: 'More options for this post' }).click();
	await expect
		.element(page.getByRole('menuitem', { name: 'Report on Bluesky' }))
		.toHaveAttribute('href', `https://bsky.app/profile/${author}/post/abc`);
	expect(page.getByRole('menuitem').all()).toHaveLength(1);
	expect(actions.request).not.toHaveBeenCalled();
	expect(actions.send).not.toHaveBeenCalled();
});

it('consumes an opaque return for the matching revision once, never auto-submits', async () => {
	const context = { viewer, subject: content, target: atmo };
	let redirect = '';
	let finish!: () => void;
	const pending = requestAccess(context, async (_scope, { returnTo }) => {
		redirect = returnTo;
		await new Promise<void>((resolve) => {
			finish = resolve;
		});
	});
	await vi.waitFor(() => expect(redirect).toContain('#report-'));
	const saved = sessionStorage.getItem('atmo:report-return');
	expect(saved).toBeTruthy();
	expect(`${saved}${redirect}`).not.toContain(viewer);
	expect(`${saved}${redirect}`).not.toContain(cid);
	history.replaceState(history.state, '', redirect);
	expect(await resume({ ...context, viewer: author })).toBe(false);
	expect(await resume({ ...context, subject: { ...content, cid: 'other' } })).toBe(false);
	actions.data.reporting.granted = true;
	render(ReportMenu, { content });
	await expect.element(button('Send report')).toBeVisible();
	expect(await resume(context)).toBe(false);
	expect(actions.send).not.toHaveBeenCalled();
	finish();
	await pending;
});
