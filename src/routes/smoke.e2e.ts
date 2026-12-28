import { expect, test } from '@playwright/test';

// These run against the production build served by `vite preview`, with local Worker bindings.
// They stay on pages that need no catalog or account, so no external service is called.

test('a legal page renders, hydrates and navigates without a reload', async ({ page }) => {
	const errors: Error[] = [];
	page.on('pageerror', (error) => errors.push(error));

	// Network idle means the client bundle has loaded and started.
	const response = await page.goto('/privacy', { waitUntil: 'networkidle' });
	expect(response?.status()).toBe(200);
	await expect(page).toHaveTitle('Privacy policy | atmo.watch');
	await expect(page.getByRole('heading', { level: 1, name: 'Privacy policy' })).toBeVisible();

	// A full page load would drop this marker; the client router keeps it.
	await page.evaluate(() => Reflect.set(window, 'e2eMarker', true));
	await page
		.getByRole('navigation', { name: 'Legal and contact' })
		.locator('a[href="/terms"]')
		.click();

	await expect(page).toHaveURL('/terms');
	await expect(page).toHaveTitle('Terms of service | atmo.watch');
	await expect(page.getByRole('heading', { level: 1, name: 'Terms of service' })).toBeVisible();
	expect(await page.evaluate(() => Reflect.get(window, 'e2eMarker'))).toBe(true);
	expect(errors).toEqual([]);
});

test('an unknown path shows the not found page with a 404 status', async ({ page }) => {
	const response = await page.goto('/no-such-page');
	expect(response?.status()).toBe(404);
	await expect(page).toHaveTitle('404 — Page not found | atmo.watch');
	await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Back home' })).toHaveAttribute('href', '/');
});
