import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { loginDialog } from '$lib/login.svelte';
import LoginDialog from './LoginDialog.svelte';
import '../../routes/layout.css';

const mocks = vi.hoisted(() => ({
	page: { url: new URL('https://atmo.watch/movie/603?tab=reviews#top'), data: { bluesky: true } },
	oauthLogin: vi.fn()
}));
vi.mock('$app/state', () => ({ page: mocks.page }));
vi.mock('$lib/atproto/oauth.remote', () => ({ oauthLogin: mocks.oauthLogin }));

afterEach(() => {
	loginDialog.hide();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

it.each(['on', 'off', 'disabled'])(
	'asks about Bluesky interactions before OAuth (%s)',
	async (mode) => {
		mocks.page.data.bluesky = mode !== 'disabled';
		mocks.oauthLogin.mockRejectedValue(new Error('Stopped before redirect'));
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Response.json({ actors: [] }))
		);
		await page.viewport(390, 844);
		render(LoginDialog);
		loginDialog.show();
		await page.getByRole('combobox').fill('reader.example');
		await page.getByRole('button', { name: 'Log in', exact: true }).click();
		const field = page.getByRole('checkbox', { name: 'Your Watch account (required)' });
		await expect.element(field).toBeChecked();
		await expect.element(field).toHaveAttribute('aria-disabled', 'true');
		expect(page.getByRole('checkbox').elements()).toHaveLength(mode === 'disabled' ? 1 : 2);
		const interaction = page.getByRole('checkbox', {
			name: 'Interact with Bluesky posts (optional)'
		});
		if (mode === 'disabled') await expect.element(interaction).not.toBeInTheDocument();
		else {
			await expect.element(interaction).toBeChecked();
			if (mode === 'off') await interaction.click();
		}
		expect(mocks.oauthLogin).not.toHaveBeenCalled();
		await page.getByRole('button', { name: 'Continue to log in' }).click();
		expect(mocks.oauthLogin).toHaveBeenCalledWith({
			handle: 'reader.example',
			returnTo: '/movie/603?tab=reviews#top',
			interact: mode === 'on'
		});
	}
);
