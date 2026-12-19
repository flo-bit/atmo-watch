import { cloudflareKV } from '@svelte-atproto/oauth/server/stores/cloudflare';
import { withTimeout } from '$lib/upstream.server';

type Awaitable<T> = T | PromiseLike<T>;

type PublicDataCache = {
	get(key: string): Awaitable<unknown | undefined>;
	set(key: string, value: unknown): Awaitable<void>;
};

type MemoryEntry = {
	bytes: number;
	expiresAt: number;
	value: unknown;
};

type CloudflareCacheStorage = CacheStorage & {
	default?: Cache;
};

const KV_CACHE_BINDING = 'MEDIA_CACHE';
const CACHE_VERSION = 'v1';
const CACHE_URL_BASE = 'https://atmo.watch/__data-cache/';
const CACHE_EXPIRY_HEADER = 'X-Atmo-Cache-Expires-At';
const MAX_MEMORY_ENTRIES = 500;
// Serialized payload budget, not an estimate of JS heap usage.
const MAX_MEMORY_BYTES = 16 * 1024 * 1024;
const memoryCache = new Map<string, MemoryEntry>();
let memoryBytes = 0;

function evict(key: string) {
	memoryBytes -= memoryCache.get(key)?.bytes ?? 0;
	memoryCache.delete(key);
}

function versionedKey(key: string) {
	return `${CACHE_VERSION}:${key}`;
}

function cacheRequest(key: string) {
	return new Request(`${CACHE_URL_BASE}${encodeURIComponent(key)}`);
}

export function getCloudflareCache() {
	try {
		return (globalThis.caches as CloudflareCacheStorage | undefined)?.default;
	} catch {
		return undefined;
	}
}

function readMemoryCache(key: string) {
	const entry = memoryCache.get(key);
	if (!entry) return undefined;
	if (entry.expiresAt <= Date.now()) {
		evict(key);
		return undefined;
	}

	// Refresh insertion order so the map behaves like a small LRU cache.
	memoryCache.delete(key);
	memoryCache.set(key, entry);
	return entry.value;
}

/** Synchronous check for a settled negative while another request was awaiting I/O. */
export function hasLocalNegative(key: string) {
	return readMemoryCache(versionedKey(key)) === null;
}

function writeMemoryCache(key: string, value: unknown, expiresAt: number, bytes: number) {
	evict(key);
	if (bytes > MAX_MEMORY_BYTES) return;
	memoryCache.set(key, { expiresAt, value, bytes });
	memoryBytes += bytes;
	while (memoryCache.size > MAX_MEMORY_ENTRIES || memoryBytes > MAX_MEMORY_BYTES) {
		const oldestKey = memoryCache.keys().next().value;
		if (oldestKey === undefined) break;
		evict(oldestKey);
	}
}

/**
 * General public data uses the Cloudflare Cache API. Entries are local to a
 * Cloudflare data center, with a small per-isolate LRU in front.
 */
export function getPublicDataCache(ttl: number): PublicDataCache {
	return {
		async get(key) {
			const memoryValue = readMemoryCache(key);
			if (memoryValue !== undefined) return memoryValue;

			const cloudflareCache = getCloudflareCache();
			if (!cloudflareCache) return undefined;

			const response = await cloudflareCache.match(cacheRequest(key));
			if (!response) return undefined;

			// Do not restart the TTL when an almost-expired edge entry warms an isolate.
			// Older entries without this header keep their existing behavior.
			const header = response.headers.get(CACHE_EXPIRY_HEADER);
			const expiresAt = Math.min(
				Date.now() + ttl * 1000,
				header === null ? Infinity : Number(header)
			);
			if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return undefined;
			const bytes = await response.arrayBuffer();
			// A non-cancellable edge read may finish after a timeout and a newer fill.
			const newer = readMemoryCache(key);
			if (newer !== undefined) return newer;
			if (expiresAt <= Date.now()) return undefined;
			const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
			writeMemoryCache(key, value, expiresAt, bytes.byteLength);
			return value;
		},
		async set(key, value) {
			const expiresAt = Date.now() + ttl * 1000;
			const bytes = new TextEncoder().encode(JSON.stringify(value));
			writeMemoryCache(key, value, expiresAt, bytes.byteLength);

			const cloudflareCache = getCloudflareCache();
			if (!cloudflareCache) return;

			await cloudflareCache.put(
				cacheRequest(key),
				new Response(bytes, {
					headers: {
						'Cache-Control': `public, max-age=${ttl}`,
						'Content-Type': 'application/json; charset=utf-8',
						[CACHE_EXPIRY_HEADER]: String(expiresAt)
					}
				})
			);
		}
	};
}

/** Use KV only for the small, slow-changing OMDb ratings dataset. */
export function getPersistentPublicDataCache(ttl: number): PublicDataCache | undefined {
	try {
		return cloudflareKV<string, unknown>(KV_CACHE_BINDING, { ttl })();
	} catch {
		return undefined;
	}
}

export async function readPublicDataCache<T>(
	cache: PublicDataCache | undefined,
	key: string
): Promise<T | undefined> {
	if (!cache) return undefined;

	try {
		return (await withTimeout('Public cache read', 750, () => cache.get(versionedKey(key)))) as
			T | undefined;
	} catch {
		// Treat cache errors as misses.
		return undefined;
	}
}

export async function writePublicDataCache(
	cache: PublicDataCache | undefined,
	key: string,
	value: unknown
): Promise<void> {
	if (!cache) return;

	try {
		await withTimeout('Public cache write', 750, () => cache.set(versionedKey(key), value));
	} catch {
		// A failed cache write should not fail the request.
	}
}

/**
 * Reads `key` from `cache`, or loads and stores it. Requests do not wait on
 * each other's loads: on Workers a promise belongs to the request that made it,
 * and when that request ends first, the others fail with "This promise was
 * created by a request that has since ended". Simultaneous misses each load.
 */
export async function cachePublicData<T>(
	cache: PublicDataCache | undefined,
	key: string,
	load: () => Promise<T>,
	shouldCache: (value: T) => boolean = () => true
): Promise<T> {
	const cached = await readPublicDataCache<T>(cache, key);
	if (cached !== undefined) return cached;

	const value = await load();
	if (shouldCache(value)) await writePublicDataCache(cache, key, value);
	return value;
}
