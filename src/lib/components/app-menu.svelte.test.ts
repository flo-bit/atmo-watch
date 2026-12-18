import { page as browser, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

const mocks = vi.hoisted(() => ({
	page: {
		url: new URL('http://localhost/'),
		route: { id: '/' as string | null },
		params: {} as Record<string, string>,
		data: {} as { profile?: { did: string } }
	},
	currentViewer: vi.fn(),
	oauthLogout: vi.fn(),
	invalidateAll: vi.fn()
}));
vi.mock('$app/state', () => ({ page: mocks.page, navigating: { to: null } }));
vi.mock('$app/navigation', () => ({
	invalidateAll: mocks.invalidateAll,
	goto: vi.fn(),
	preloadCode: vi.fn(),
	preloadData: vi.fn()
}));
vi.mock('$lib/atproto/oauth.remote', () => ({
	currentViewer: mocks.currentViewer,
	oauthLogout: mocks.oauthLogout
}));
vi.mock('$lib/poster-state.remote', () => ({ loadPosterStatesFor: vi.fn() }));

import { loginDialog } from '$lib/login.svelte';
import { setViewer, signOut } from '$lib/sign-out';
import { posterSheet, posterStates } from '$lib/poster-state.svelte';
import { createListDialog } from '$lib/list.svelte';
import { checkViewer } from '$lib/viewer';
import { reviewDialog } from '$lib/review.svelte';
import { videoDialog } from '$lib/video.svelte';
import AppMenu from './AppMenu.svelte';
import '../../routes/layout.css';

const VIEWER = 'did:plc:viewer';

function at(path: string, route: string | null, params: Record<string, string> = {}, data = {}) {
	mocks.page.url = new URL(path, 'http://localhost');
	mocks.page.route = { id: route };
	mocks.page.params = params;
	mocks.page.data = data;
}

/** The bottom bar; the tests run at phone width, where the sidebar is hidden. */
function nav() {
	return browser.getByRole('navigation', { name: 'Main navigation' });
}

beforeEach(async () => {
	document.body.className = 'atmo zinc fuchsia dark';
	await browser.viewport(390, 844);
	at('/', '/');
	mocks.currentViewer.mockReset();
	mocks.oauthLogout.mockReset().mockResolvedValue({ ok: true });
	mocks.invalidateAll.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
	loginDialog.hide();
	reviewDialog.hide();
	videoDialog.hide();
});

it('offers to log in when signed out, without a profile', async () => {
	render(AppMenu, { did: null });
	await nav().getByRole('button', { name: 'Log in' }).click();
	expect(loginDialog.open).toBe(true);
	expect(nav().getByRole('link', { name: 'Profile' }).elements()).toHaveLength(0);
	expect(nav().getByRole('link', { name: 'Settings' }).elements()).toHaveLength(0);
	expect(nav().getByRole('button', { name: 'Account menu' }).elements()).toHaveLength(0);
});

it.each([390, 1440])('links to settings beside the account at %ipx', async (width) => {
	await browser.viewport(width, 900);
	at('/settings', '/settings');
	render(AppMenu, { did: VIEWER });
	const settings = browser.getByRole('link', { name: 'Settings' });
	await expect.element(settings).toHaveAttribute('href', '/settings');
	await expect.element(settings).toHaveAttribute('aria-current', 'page');
	await expect.element(browser.getByRole('button', { name: 'Account menu' })).toBeVisible();
});

it('links to the viewer’s profile, marked current on its tabs', async () => {
	at('/tools', '/tools');
	const { unmount } = render(AppMenu, { did: VIEWER });
	const profile = nav().getByRole('link', { name: 'Profile', exact: true });
	await expect.element(profile).toHaveAttribute('href', `/profile/${VIEWER}`);
	await expect.element(profile).not.toHaveAttribute('aria-current');
	unmount();

	// Reached by handle: the profile's data has the DID.
	at(
		'/profile/me.test/diary',
		'/profile/[actor]/diary',
		{ actor: 'me.test' },
		{
			profile: { did: VIEWER }
		}
	);
	render(AppMenu, { did: VIEWER });
	await expect.element(profile).toHaveAttribute('aria-current', 'page');
});

it('is not current on someone else’s profile', async () => {
	at(
		'/profile/did:plc:other',
		'/profile/[actor]',
		{ actor: 'did:plc:other' },
		{
			profile: { did: 'did:plc:other' }
		}
	);
	render(AppMenu, { did: VIEWER });
	await expect
		.element(nav().getByRole('link', { name: 'Profile', exact: true }))
		.not.toHaveAttribute('aria-current');
});

it('opens an account menu with the profile and sign out', async () => {
	render(AppMenu, { did: VIEWER, avatarUrl: undefined });
	await nav().getByRole('button', { name: 'Account menu' }).click();
	const menu = browser.getByRole('menu');
	await expect.element(menu).toBeVisible();
	await expect
		.element(menu.getByRole('menuitem', { name: 'Go to profile' }))
		.toHaveAttribute('href', `/profile/${VIEWER}`);
	await expect.element(menu.getByRole('menuitem', { name: 'Sign out' })).toBeVisible();
	await userEvent.keyboard('{Escape}');
	await expect.element(menu).not.toBeInTheDocument();
});

it('signs out, closes dialogs that need a session and reloads the data', async () => {
	render(AppMenu, { did: VIEWER });
	reviewDialog.open = true;
	videoDialog.open = true;
	await nav().getByRole('button', { name: 'Account menu' }).click();
	await browser.getByRole('menuitem', { name: 'Sign out' }).click();
	await expect.poll(() => mocks.invalidateAll).toHaveBeenCalledOnce();
	expect(mocks.oauthLogout).toHaveBeenCalledOnce();
	expect(mocks.oauthLogout.mock.invocationCallOrder[0]).toBeLessThan(
		mocks.invalidateAll.mock.invocationCallOrder[0]
	);
	expect(reviewDialog.open).toBe(false);
	expect(videoDialog.open).toBe(false);
});

it('keeps the dialogs but still reloads the data when signing out fails', async () => {
	vi.spyOn(console, 'error').mockImplementation(() => {});
	mocks.oauthLogout.mockRejectedValue(new Error('offline'));
	render(AppMenu, { did: VIEWER });
	reviewDialog.open = true;
	await nav().getByRole('button', { name: 'Account menu' }).click();
	await browser.getByRole('menuitem', { name: 'Sign out' }).click();
	await expect.poll(() => mocks.invalidateAll).toHaveBeenCalledOnce();
	expect(reviewDialog.open).toBe(true);
});

it('closes drafts and sheets on a direct account switch, not a same-viewer refresh', () => {
	setViewer(VIEWER);
	const item = { title: 'Alien', creativeWorkType: 'movie' as const, tmdbId: 348, poster: null };
	reviewDialog.show(item, { rating: 7 });
	videoDialog.open = true;
	createListDialog.show(item);
	posterSheet.show(item);
	setViewer(VIEWER);
	expect(reviewDialog.open).toBe(true);
	setViewer('did:plc:other');
	expect(posterStates.did).toBe('did:plc:other');
	for (const dialog of [reviewDialog, videoDialog, createListDialog, posterSheet])
		expect(dialog.open).toBe(false);
	setViewer(null);
});

it('discovers a login in another tab after rendering signed out', async () => {
	at('/', '/', {}, { did: null });
	mocks.currentViewer.mockResolvedValue(VIEWER);
	await checkViewer();
	expect(mocks.invalidateAll).toHaveBeenCalledOnce();
});

it('coalesces tab checks and ignores offline or stale responses after a viewer change', async () => {
	at('/', '/', {}, { did: VIEWER });
	mocks.currentViewer.mockRejectedValueOnce(new Error('offline'));
	await checkViewer();
	expect(mocks.invalidateAll).not.toHaveBeenCalled();
	mocks.currentViewer.mockResolvedValue(null);
	const stale = checkViewer();
	at('/', '/', {}, { did: 'did:plc:other' });
	await stale;
	expect(mocks.invalidateAll).not.toHaveBeenCalled();
	await Promise.all([checkViewer(), checkViewer()]);
	expect(mocks.currentViewer).toHaveBeenCalledTimes(3);
	expect(mocks.invalidateAll).toHaveBeenCalledOnce();
	expect(mocks.oauthLogout).not.toHaveBeenCalled();
});

it('signs out once at a time and never rejects', async () => {
	vi.spyOn(console, 'error').mockImplementation(() => {});
	mocks.invalidateAll.mockRejectedValue(new Error('offline'));
	await Promise.all([signOut(), signOut()]);
	expect(mocks.oauthLogout).toHaveBeenCalledOnce();
	await expect(signOut()).resolves.toBeUndefined();
	expect(mocks.oauthLogout).toHaveBeenCalledTimes(2);
});

it('fits the profile into the bottom bar on a phone', async () => {
	render(AppMenu, { did: VIEWER });
	const bar = nav().element() as HTMLElement;
	await expect.element(nav().getByRole('button', { name: 'Account menu' })).toBeVisible();
	expect(getComputedStyle(bar).gridTemplateColumns.split(' ')).toHaveLength(5);
	for (const item of bar.querySelectorAll<HTMLElement>(':scope > a, :scope > button')) {
		const box = item.getBoundingClientRect();
		expect(box.right).toBeLessThanOrEqual(bar.getBoundingClientRect().right);
		expect(box.height).toBe(40);
	}
});
