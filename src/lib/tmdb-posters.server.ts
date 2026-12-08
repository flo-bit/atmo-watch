import { TMDBError } from '@lorenzopant/tmdb';
import { cachePublicData, getPublicDataCache } from '$lib/cache.server';
import { getTmdbJson } from '$lib/tmdb-request.server';
import type { MediaSummary } from '$lib/types';
import { mediaKey, yearOf } from '$lib/utils';

const POSTER_TTL = 7 * 24 * 60 * 60;
/** Workers allow six open connections per request; more would only queue. */
const CONCURRENCY = 6;
/** Past this, the rest of the page keeps its placeholders. */
const BUDGET_MS = 3_000;

type TmdbPoster = { path: string | null; year: string | null };
type TmdbTitle = { poster_path?: string | null; release_date?: string; first_air_date?: string };

async function getTmdbPoster(item: MediaSummary, signal: AbortSignal): Promise<TmdbPoster | null> {
	const path = `${item.creativeWorkType === 'movie' ? 'movie' : 'tv'}/${item.tmdbId}`;
	try {
		return await cachePublicData(
			getPublicDataCache(POSTER_TTL),
			`tmdb:poster:v1:${item.creativeWorkType}:${item.tmdbId}`,
			async () => {
				try {
					const title = await getTmdbJson<TmdbTitle>(path, {}, signal);
					return {
						path: title.poster_path || null,
						year: yearOf(title.release_date ?? title.first_air_date)
					};
				} catch (cause) {
					// A title TMDB doesn't know has no poster; remember that too.
					if (cause instanceof TMDBError && cause.http_status_code === 404) {
						return { path: null, year: null };
					}
					throw cause;
				}
			}
		);
	} catch {
		return null;
	}
}

/**
 * Records without a poster of their own (popfeed's watched lists, for one) get
 * TMDB's. Fills `poster` (and a missing `year`) in place, one lookup per title,
 * cached publicly for a week. Titles still without a poster show a placeholder.
 */
export async function fillMissingPosters(items: readonly MediaSummary[]): Promise<void> {
	const missing = new Map<string, MediaSummary[]>();
	for (const item of items) {
		if (item.poster) continue;
		const key = mediaKey(item);
		missing.set(key, [...(missing.get(key) ?? []), item]);
	}
	if (!missing.size) return;

	const signal = AbortSignal.timeout(BUDGET_MS);
	const queue = [...missing.values()];
	const worker = async () => {
		for (let group = queue.shift(); group && !signal.aborted; group = queue.shift()) {
			const poster = await getTmdbPoster(group[0], signal);
			if (!poster) continue;
			for (const item of group) {
				if (poster.path) item.poster = { source: 'tmdb', path: poster.path };
				if (!item.year && poster.year) item.year = poster.year;
			}
		}
	};
	await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
}
