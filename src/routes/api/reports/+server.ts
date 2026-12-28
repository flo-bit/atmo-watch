import { atmo, type Submission } from '@atmo-dev/reporting';
import { submit, type Result } from '@atmo-dev/reporting/server';
import type { Database } from '@atmo-dev/contrail';
import { atproto } from '$lib/atproto';
import { confirmNative, enabled } from '$lib/reporting/policy.server';
import { ensureInit } from '$lib/server/contrail/runtime';
import type { RequestHandler } from './$types';

function reply(status: Result) {
	return Response.json(status, { headers: { 'cache-control': 'private, no-store' } });
}

export const POST: RequestHandler = async ({ url, request, platform, locals }) => {
	if (
		!enabled(url.origin) ||
		request.headers.get('origin') !== url.origin ||
		request.headers.get('content-type') !== 'application/json' ||
		url.search
	)
		return reply('unavailable');
	const { did, session, client } = locals;
	if (!did || !session || !client) return reply('session');
	const db = platform?.env.DB;
	if (!db || !request.body) return reply('unavailable');
	let input: Submission;
	try {
		const reader = request.body.getReader();
		const buffer = new Uint8Array(24_576);
		let size = 0;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (value.length > buffer.length - size) {
				await reader.cancel();
				return reply('invalid');
			}
			buffer.set(value, size);
			size += value.length;
		}
		input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size)));
	} catch {
		return reply('invalid');
	}
	try {
		await ensureInit(db);
	} catch {
		return reply('unavailable');
	}
	try {
		return reply(
			await submit(
				atmo,
				{ did, session, client, permissions: () => atproto.api.getPermissions() },
				input,
				confirmNative(db as unknown as Database)
			)
		);
	} catch {
		return reply('uncertain');
	}
};
