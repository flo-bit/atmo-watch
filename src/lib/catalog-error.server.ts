import { error } from '@sveltejs/kit';
import { TMDBError } from './tmdb.server';
import { DeadlineError } from './upstream.server';

/** Only translate known provider failures. Preserve application exceptions. */
export function catalogError(
	cause: unknown,
	setHeaders: (headers: Record<string, string>) => void
): never {
	if (cause instanceof TMDBError && cause.http_status_code === 404) error(404, 'Not found');
	if (!(cause instanceof TMDBError || cause instanceof DeadlineError)) throw cause;
	setHeaders({ 'Cache-Control': 'no-store' });
	const status = cause instanceof DeadlineError ? 504 : cause.http_status_code === 429 ? 503 : 502;
	error(status, 'Catalog unavailable. Try again shortly.');
}
