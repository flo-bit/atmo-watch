import { json, type RequestHandler } from '@sveltejs/kit';
import { searchMedia, TMDBError } from '$lib/tmdb.server';
import { DeadlineError } from '$lib/upstream.server';

export const GET: RequestHandler = async ({ url, request, setHeaders }) => {
	const query = url.searchParams.get('q')?.trim() ?? '';
	try {
		const results = query.length < 2 ? [] : await searchMedia(query, request.signal);
		setHeaders({ 'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600' });
		return json(results);
	} catch (cause) {
		if (!(cause instanceof TMDBError || cause instanceof DeadlineError)) throw cause;
		setHeaders({ 'Cache-Control': 'no-store' });
		const status =
			cause instanceof DeadlineError ? 504 : cause.http_status_code === 429 ? 503 : 502;
		return json({ message: 'TMDB search is unavailable' }, { status });
	}
};
