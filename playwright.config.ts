import { defineConfig } from '@playwright/test';

export default defineConfig({
	webServer: {
		command: 'pnpm run build && pnpm run preview',
		port: 4173,
		// The build alone can take longer than the default minute on a busy machine.
		timeout: 180_000,
		// Sign-in refuses to start outside dev without a cookie secret. This one is for tests only.
		env: { COOKIE_SECRET: 'e2e-only-cookie-secret' }
	},
	testMatch: '**/*.e2e.{ts,js}'
});
