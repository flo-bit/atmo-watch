import { afterEach, expect, it, vi } from 'vitest';
import { getPublicDataCache } from './cache.server';
import { installTestCache } from './testing/cache';

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it('bounds isolate retention by serialized bytes before 500 entries', async () => {
	const { cache } = installTestCache();
	const publicData = getPublicDataCache(300);
	const text = 'x'.repeat(200 * 1024);
	for (let index = 0; index < 85; index++) await publicData.set(`large:${index}`, text);
	expect(await publicData.get('large:84')).toBe(text);
	expect(cache.match).not.toHaveBeenCalled();
	expect(await publicData.get('large:0')).toBe(text);
	expect(cache.match).toHaveBeenCalledOnce();
});

it('does not extend edge freshness when the body stalls past absolute expiry', async () => {
	vi.useFakeTimers();
	const { cache } = installTestCache();
	const publicData = getPublicDataCache(300);
	const response = Response.json(
		{ old: true },
		{ headers: { 'X-Atmo-Cache-Expires-At': String(Date.now() + 100) } }
	);
	vi.spyOn(response, 'arrayBuffer').mockImplementation(async () => {
		vi.advanceTimersByTime(200);
		return new TextEncoder().encode('{"old":true}').buffer;
	});
	vi.spyOn(response, 'json').mockImplementation(async () => {
		vi.advanceTimersByTime(200);
		return { old: true };
	});
	cache.match.mockResolvedValueOnce(response);
	expect(await publicData.get('expired')).toBeUndefined();
	expect(await publicData.get('expired')).toBeUndefined();
});
