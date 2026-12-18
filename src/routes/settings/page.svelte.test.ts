import { page } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

const mocks = vi.hoisted(() => ({
	url: new URL('http://127.0.0.1/settings'),
	requestPermissions: vi.fn(),
	invalidateAll: vi.fn(),
	update: vi.fn(),
	result: { type: 'success', status: 200, data: {} } as Record<string, unknown>,
	remember: vi.fn()
}));
vi.mock('$app/state', () => ({
	page: {
		get url() {
			return mocks.url;
		}
	}
}));
vi.mock('$app/navigation', () => ({ invalidateAll: mocks.invalidateAll }));
vi.mock('@svelte-atproto/oauth/client', () => ({ requestPermissions: mocks.requestPermissions }));
vi.mock('$lib/atproto/preferred-client.svelte', () => ({
	preferredClientCache: { remember: mocks.remember }
}));
// Drives SvelteKit's enhance contract without a server.
vi.mock('$app/forms', () => ({
	enhance(
		form: HTMLFormElement,
		submit: (input: { formData: FormData; cancel: () => void }) => unknown
	) {
		form.addEventListener('submit', async (event) => {
			event.preventDefault();
			let cancelled = false;
			const after = await submit({
				formData: new FormData(form),
				cancel: () => (cancelled = true)
			});
			if (!cancelled && typeof after === 'function') {
				await after({ result: mocks.result, update: mocks.update });
			}
		});
	}
}));

import SettingsPage from './+page.svelte';
import '../layout.css';

const ALICE = 'did:plc:alice';
const DRAFT_KEY = 'watch:preferred-client-draft';

function show(overrides: Record<string, unknown> = {}) {
	return render(SettingsPage, {
		props: {
			data: {
				did: ALICE,
				avatarUrl: undefined,
				canSave: true,
				preferredClient: { client: 'blacksky' },
				loadFailed: false,
				...overrides
			} as never,
			form: null,
			params: {}
		} as never
	});
}
const select = () => page.getByLabelText('Preferred social app');

beforeEach(() => {
	vi.clearAllMocks();
	sessionStorage.clear();
	mocks.url = new URL('http://127.0.0.1/settings');
	mocks.result = { type: 'success', status: 200, data: {} };
	mocks.requestPermissions.mockResolvedValue(undefined);
});

describe('settings page', () => {
	it('asks signed-out visitors to log in', async () => {
		show({ did: null, canSave: false, preferredClient: null });
		await expect.element(page.getByRole('button', { name: 'Log in' })).toBeVisible();
		await expect.element(select()).not.toBeInTheDocument();
	});
	it('does not offer to overwrite a selection that failed to load', async () => {
		show({ loadFailed: true, preferredClient: null });
		await expect.element(page.getByRole('alert')).toHaveTextContent('Could not load');
		await expect.element(select()).not.toBeInTheDocument();
		await page.getByRole('button', { name: 'Try again' }).click();
		expect(mocks.invalidateAll).toHaveBeenCalledOnce();
		expect(mocks.remember).not.toHaveBeenCalled();
	});
	it('shows the saved selection and seeds the cache with it', async () => {
		show();
		await expect.element(select()).toHaveValue('blacksky');
		expect(mocks.remember).toHaveBeenCalledWith(ALICE, { client: 'blacksky' });
	});
	it('saves with the grant and updates the cache for the same viewer', async () => {
		mocks.result = {
			type: 'success',
			status: 200,
			data: { saved: true, did: ALICE, preferredClient: { client: 'mu' } }
		};
		show();
		await select().selectOptions('mu');
		await page.getByRole('button', { name: 'Save' }).click();
		await expect.element(page.getByRole('status')).toHaveTextContent('Saved.');
		expect(mocks.remember).toHaveBeenLastCalledWith(ALICE, { client: 'mu' });
		expect(mocks.update).toHaveBeenCalledWith({ reset: false });
		expect(mocks.requestPermissions).not.toHaveBeenCalled();
	});
	it('shows a server error message', async () => {
		mocks.result = { type: 'failure', status: 409, data: { message: 'Changed elsewhere.' } };
		show();
		await page.getByRole('button', { name: 'Save' }).click();
		await expect.element(page.getByRole('alert')).toHaveTextContent('Changed elsewhere.');
	});
	it('requests only the preference permission on Save, keeps the choice and never replays it', async () => {
		show({ canSave: false });
		await select().selectOptions('witchsky');
		await page.getByRole('button', { name: 'Save' }).click();
		await vi.waitFor(() => expect(mocks.invalidateAll).toHaveBeenCalled());
		expect(mocks.requestPermissions).toHaveBeenCalledExactlyOnceWith(
			'repo:social.atmo.actor.preferredClient?action=create&action=update',
			expect.objectContaining({ returnTo: '/settings', requirements: expect.any(Array) })
		);
		expect(mocks.update).not.toHaveBeenCalled();
		await expect.element(select()).toHaveValue('witchsky');
		expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
	});
	it('restores a draft once after authorization, only for the same account', async () => {
		sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ did: ALICE, value: { client: 'mu' } }));
		const first = show();
		await expect.element(select()).toHaveValue('mu');
		await expect.element(page.getByRole('status')).toHaveTextContent('Press Save to finish.');
		expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
		first.unmount();

		sessionStorage.setItem(
			DRAFT_KEY,
			JSON.stringify({ did: 'did:plc:bob', value: { client: 'mu' } })
		);
		show();
		await expect.element(select()).toHaveValue('blacksky');
	});
	it('reports a denied authorization from the callback', async () => {
		mocks.url = new URL('http://127.0.0.1/settings?error=auth_denied');
		show({ canSave: false });
		await expect.element(page.getByRole('alert')).toHaveTextContent('not saved');
	});
	it('reports a failed permission request without saving', async () => {
		mocks.requestPermissions.mockRejectedValue(new Error('down'));
		show({ canSave: false });
		await page.getByRole('button', { name: 'Save' }).click();
		await expect.element(page.getByRole('alert')).toHaveTextContent('Could not allow saving');
		expect(mocks.update).not.toHaveBeenCalled();
	});
	it('sends the next Save to authorization after a refused write, never replaying it', async () => {
		mocks.result = { type: 'failure', status: 403, data: { permission: true } };
		show();
		await select().selectOptions('mu');
		await page.getByRole('button', { name: 'Save' }).click();
		await expect.element(page.getByRole('alert')).toHaveTextContent('Press Save again');
		expect(mocks.update).toHaveBeenCalledOnce();
		expect(mocks.requestPermissions).not.toHaveBeenCalled();

		await page.getByRole('button', { name: 'Save' }).click();
		await vi.waitFor(() => expect(mocks.requestPermissions).toHaveBeenCalledOnce());
		await vi.waitFor(() => expect(mocks.invalidateAll).toHaveBeenCalledOnce());
		expect(mocks.update).toHaveBeenCalledOnce();
		await expect.element(select()).toHaveValue('mu');
	});
});
