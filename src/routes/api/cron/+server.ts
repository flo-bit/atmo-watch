import { pruneD1Sessions } from '@svelte-atproto/oauth/server/stores/cloudflare';
import { publisher } from '$lib/server/mentions';
import { runIngestion } from '$lib/server/contrail/cron';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request, platform }) => {
	const secret = platform?.env.CRON_SECRET;
	if (!secret || request.headers.get('X-Cron-Secret') !== secret) {
		return new Response('Unauthorized', { status: 401 });
	}
	if (!platform?.env.DB) return new Response('Database unavailable', { status: 503 });
	// One bounded pass daily, separate from ingestion. Never log D1 errors or session data.
	const now = new Date();
	if (now.getUTCHours() === 3 && now.getUTCMinutes() === 17) {
		platform.context.waitUntil(
			pruneD1Sessions(platform.env.OAUTH_DB)
				.then((count) => {
					if (count === 1000) console.warn('[cron] OAuth pruning reached its daily limit.');
				})
				.catch(() => console.warn('[cron] OAuth pruning failed.'))
		);
	}
	try {
		await runIngestion(platform.env.DB);
	} catch {
		return new Response('Ingestion failed; check Worker logs', { status: 503 });
	}
	// Never put the optional ranking refresh on ingestion's critical path.
	if (publisher()) {
		const db = platform.env.DB;
		platform.context.waitUntil(
			import('$lib/server/sky-ranking')
				.then(({ refreshPopular }) => refreshPopular(db))
				.catch(() => console.warn('[cron] Popular review refresh failed.'))
		);
	}
	return new Response('OK');
};
