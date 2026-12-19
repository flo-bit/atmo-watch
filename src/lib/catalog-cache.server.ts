import { getRequestEvent } from '$app/server';
import { TMDBError } from '@lorenzopant/tmdb';
import { getPublicDataCache, readPublicDataCache, writePublicDataCache } from './cache.server';

// Workers I/O cannot be shared across requests. Keep only the settled public
// value in shared caches; never join work owned by another request or signal.
const requests = new WeakMap<object, Map<string, Promise<unknown>>>();
function currentLoads() {
	try {
		const { locals } = getRequestEvent();
		let loads = requests.get(locals);
		if (!loads) requests.set(locals, (loads = new Map()));
		return loads;
	} catch {
		return undefined; // A script or a scheduled task, outside a Kit request.
	}
}

/** Only for public, non-null catalog objects addressed by ID. */
export function catalogRead<T extends object>(
	cache: ReturnType<typeof getPublicDataCache>,
	key: string,
	load: () => Promise<T>,
	signal?: AbortSignal
): Promise<T> {
	const loads = signal ? undefined : currentLoads();
	const pending = loads?.get(key);
	if (pending) return pending as Promise<T>;
	async function read() {
		const cached = await readPublicDataCache<T | null>(cache, key);
		if (cached === null) throw new TMDBError('Catalog entry not found', 404);
		if (cached !== undefined) return cached;
		try {
			signal?.throwIfAborted();
			const value = await load();
			await writePublicDataCache(cache, key, value);
			return value;
		} catch (cause) {
			if (cause instanceof TMDBError && cause.http_status_code === 404) {
				await writePublicDataCache(getPublicDataCache(120), key, null);
			}
			throw cause;
		}
	}
	const result = read().finally(() => loads?.delete(key));
	loads?.set(key, result);
	return result;
}
