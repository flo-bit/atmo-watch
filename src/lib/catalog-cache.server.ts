import { getRequestEvent } from '$app/server';
import { TMDBError } from '@lorenzopant/tmdb';
import { DeadlineError, withTimeout } from './upstream.server';
import {
	getPublicDataCache,
	hasLocalNegative,
	readPublicDataCache,
	writePublicDataCache
} from './cache.server';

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

// Edge persistence must never hide an already known exclusion or consume the
// remainder of the page deadline. writePublicDataCache absorbs cache failures.
function persist(write: Promise<void>) {
	try {
		getRequestEvent().platform?.context.waitUntil(write);
	} catch {
		// No Worker lifetime extension outside Kit.
	}
}

/** Only for public, non-null catalog objects addressed by ID. */
export function catalogRead<T extends object>(
	cache: ReturnType<typeof getPublicDataCache>,
	key: string,
	load: (deadline: AbortSignal) => Promise<T>,
	{
		signal,
		denyKey = key,
		timeoutMs = 2500
	}: { signal?: AbortSignal; denyKey?: string; timeoutMs?: number } = {}
): Promise<T> {
	const loads = signal ? undefined : currentLoads();
	const pending = loads?.get(key);
	if (pending) return pending as Promise<T>;
	async function read(deadline: AbortSignal) {
		const cached = await readPublicDataCache<T | null>(cache, key);
		if (cached === null || hasLocalNegative(denyKey))
			throw new TMDBError('Catalog entry not found', 404);
		if (cached !== undefined) return cached;
		let value: T;
		try {
			deadline.throwIfAborted();
			value = await load(deadline);
			deadline.throwIfAborted();
		} catch (cause) {
			if (cause instanceof TMDBError && cause.http_status_code === 404) {
				persist(writePublicDataCache(getPublicDataCache(120), denyKey, null));
			}
			throw cause;
		}
		// A second request may have learned this entry is now excluded.
		if (hasLocalNegative(denyKey)) throw new TMDBError('Catalog entry not found', 404);
		persist(writePublicDataCache(cache, key, value));
		return value;
	}
	const result = withTimeout('Catalog read', timeoutMs, read, signal)
		.catch((cause) => {
			if (cause instanceof DeadlineError) throw new TMDBError('Catalog read timed out', 504);
			throw cause;
		})
		.finally(() => loads?.delete(key));
	loads?.set(key, result);
	return result;
}
