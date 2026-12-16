import { TMDBError } from '@lorenzopant/tmdb';
import { cachePublicData, getPublicDataCache } from '$lib/cache.server';
import { getTmdbJson } from '$lib/tmdb-request.server';
import { mediaKey, type MediaSummary, yearOf } from '@atmo-dev/kit/watch-data';
import { timed } from '$lib/server/timing';

const POSTER_TTL = 7 * 24 * 60 * 60;
/** Workers allow six open connections per request; more would only queue. */
const CONCURRENCY = 6;
/** Past this, the rest of the page keeps its placeholders. */
const BUDGET_MS = 3_000;

type TmdbPoster = { path: string | null; title: string | null; year: string | null };
type TmdbTitle = {
	adult?: boolean;
	title?: string;
	name?: string;
	poster_path?: string | null;
	release_date?: string;
	first_air_date?: string;
};

async function getTmdbTitle(item: MediaSummary, signal: AbortSignal): Promise<TmdbPoster | null> {
	const path = `${item.creativeWorkType === 'movie' ? 'movie' : 'tv'}/${item.tmdbId}`;
	try {
		return await cachePublicData(
			getPublicDataCache(POSTER_TTL),
			`tmdb:title-art:v2:${item.creativeWorkType}:${item.tmdbId}`,
			async () => {
				try {
					const title = await getTmdbJson<TmdbTitle>(path, {}, signal);
					// Adult titles are treated as missing, as on their own pages.
					if (title.adult) return { path: null, title: null, year: null };
					return {
						path: title.poster_path || null,
						title: title.title || title.name || null,
						year: yearOf(title.release_date ?? title.first_air_date)
					};
				} catch (cause) {
					// A title TMDB doesn't know has no poster; remember that too.
					if (cause instanceof TMDBError && cause.http_status_code === 404) {
						return { path: null, title: null, year: null };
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
 * TMDB's. Fills `poster`, and a missing `title` or `year`, in place: one lookup
 * per title, cached publicly for a week. Titles still without a poster show a
 * placeholder.
 */
export async function fillMissingPosters(items: readonly MediaSummary[]): Promise<void> {
	const missing = new Map<string, MediaSummary[]>();
	for (const item of items) {
		if (item.poster && item.title) continue;
		const key = mediaKey(item);
		missing.set(key, [...(missing.get(key) ?? []), item]);
	}
	if (!missing.size) return;

	const signal = AbortSignal.timeout(BUDGET_MS);
	const queue = [...missing.values()];
	const worker = async () => {
		for (let group = queue.shift(); group && !signal.aborted; group = queue.shift()) {
			const poster = await getTmdbTitle(group[0], signal);
			if (!poster) continue;
			for (const item of group) {
				if (poster.path && !item.poster) item.poster = { source: 'tmdb', path: poster.path };
				if (!item.title && poster.title) item.title = poster.title;
				if (!item.year && poster.year) item.year = poster.year;
			}
		}
	};
	await timed('posters', () =>
		Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker))
	);
}
