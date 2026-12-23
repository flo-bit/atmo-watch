import { submissions } from '@atmo-dev/reporting/client';
import type { Result } from '@atmo-dev/reporting/server';

// Browser only. Keep the guard across duplicate cards and modal closes, never across devices.
export const send = submissions(async (input) => {
	const response = await fetch('/api/reports', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(input),
		mode: 'same-origin',
		redirect: 'error',
		cache: 'no-store',
		referrerPolicy: 'origin',
		signal: AbortSignal.timeout(20_000)
	});
	if (
		(response.status === 403 || response.status === 503) &&
		response.headers.get('x-watch-report') === 'not-dispatched'
	)
		return 'unavailable';
	if (
		response.status !== 200 ||
		!response.headers.get('content-type')?.startsWith('application/json')
	)
		return 'uncertain';
	return (await response.json()) as Result;
});
