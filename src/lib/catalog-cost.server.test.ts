/**
 * Anonymous catalog pages on realistic synthetic TMDB payloads, offline.
 *
 * Always: the page data and server-rendered HTML must stay byte-identical
 * (hashes below were recorded on 8e0fa13, before any cost work).
 * With CATALOG_BENCH=1: also prints warmed timings and payload sizes.
 *
 *   CATALOG_BENCH=1 corepack pnpm vitest run --project server src/lib/catalog-cost.server.test.ts
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { render } from 'svelte/server';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installTestCache } from './testing/cache';
// Static, so the components share one Svelte runtime with `render` across module resets.
import ItemPage from './components/ItemPage.svelte';
import CastPage from '../routes/cast/[id]/+page.svelte';
import {
	MODEST,
	POPULAR,
	movieFixture,
	personFixture,
	seasonFixture,
	showFixture
} from './testing/tmdb-fixtures';

// Kit's own serializer, without adding a direct dependency.
const kitRequire = createRequire(
	createRequire(import.meta.url).resolve('@sveltejs/kit/package.json')
);
const { uneval } = kitRequire('devalue') as { uneval(value: unknown): string };

const scope = vi.hoisted(() => ({ locals: {}, url: new URL('https://test.invalid/') }));
vi.mock('$app/server', () => ({ getRequestEvent: () => scope }));
vi.mock('$app/state', () => ({ page: scope }));
vi.mock('$env/dynamic/private', () => ({ env: { TMDB_ACCESS_TOKEN: 'synthetic' } }));
vi.mock('$lib/media-curation.server', () => ({ getMediaArtworkOverride: async () => null }));
vi.mock('$lib/reviews.server', () => ({}));
vi.mock('@svelte-atproto/oauth/server/stores/cloudflare', () => ({ cloudflareKV: vi.fn() }));
// Remote functions are only imported while rendering; none run for an anonymous viewer.
vi.mock('$lib/atproto/oauth.remote', () => ({}));
vi.mock('$lib/list-write.remote', () => ({}));
vi.mock('$lib/review-write.remote', () => ({}));
vi.mock('$lib/poster-state.remote', () => ({}));
vi.mock('$lib/review-interactions.remote', () => ({}));
vi.mock('$lib/comment-write.remote', () => ({}));
vi.mock('$lib/video-write.remote', () => ({}));
vi.mock('$lib/bluesky.remote', () => ({}));
vi.mock('$lib/profile-cover.remote', () => ({}));

const BENCH = process.env.CATALOG_BENCH === '1';
const fixtures: Record<string, unknown> = {
	'movie/550': movieFixture(550, POPULAR),
	'movie/551': movieFixture(551, MODEST),
	'tv/1399': showFixture(1399, POPULAR),
	'tv/1399/season/2': seasonFixture(1399, 2),
	'person/287': personFixture(287)
};
const bodies = Object.fromEntries(
	Object.entries(fixtures).map(([path, value]) => [path, JSON.stringify(value)])
);
const fetcher = vi.fn(async (input: URL | string) => {
	const path = new URL(input).pathname.replace('/3/', '');
	const body = bodies[path];
	return body
		? new Response(body, { headers: { 'content-type': 'application/json' } })
		: new Response('', { status: 404 });
});

type Tmdb = typeof import('./tmdb.server');
const pages = {
	'movie (popular)': (tmdb: Tmdb) => tmdb.getStreamingMediaPage(550, 'movie', 'AA'),
	'movie (modest)': (tmdb: Tmdb) => tmdb.getStreamingMediaPage(551, 'movie', 'AA'),
	tv: (tmdb: Tmdb) => tmdb.getStreamingMediaPage(1399, 'tv_show', 'BA'),
	'tv videos': (tmdb: Tmdb) => tmdb.getMediaVideosPage(1399, 'tv_show'),
	'tv season': (tmdb: Tmdb) => tmdb.getTvSeasonPage(1399, 2),
	cast: (tmdb: Tmdb) => tmdb.getPersonPage(287),
	// Other readers of the same cached title.
	'record metadata': async (tmdb: Tmdb) => ({
		movie: await tmdb.getReviewRecordMetadata(550, 'movie'),
		show: await tmdb.getReviewRecordMetadata(1399, 'tv_show')
	}),
	mix: (tmdb: Tmdb) =>
		tmdb.getMixSources([
			{ tmdbId: 550, creativeWorkType: 'movie' },
			{ tmdbId: 1399, creativeWorkType: 'tv_show' }
		]),
	'artwork editor': async (tmdb: Tmdb) => ({
		movie: await tmdb.getMediaArtworkEditor(550, 'movie'),
		show: await tmdb.getMediaArtworkEditor(1399, 'tv_show'),
		header: await tmdb.getMediaHeader(1399, 'tv_show'),
		details: await tmdb.getDetails(551, 'movie')
	})
} as const;
type PageName = keyof typeof pages;

/** Promises (streamed OMDb ratings) settle separately and are not part of the snapshot. */
async function settle(value: Record<string, unknown>) {
	const entries = await Promise.all(
		Object.entries(value).map(async ([key, entry]) => [key, await entry] as const)
	);
	return Object.fromEntries(entries);
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 16);

let caches: ReturnType<typeof installTestCache>;
beforeEach(() => {
	scope.locals = {};
	caches = installTestCache();
	vi.stubGlobal('fetch', fetcher);
	fetcher.mockClear();
});
afterAll(() => vi.unstubAllGlobals());

/** A new isolate: empty in-memory cache, same data-center cache. */
async function isolate() {
	vi.resetModules();
	return import('./tmdb.server');
}

async function titleHtml(data: Record<string, unknown>) {
	const props = {
		...data,
		did: null,
		reviews: [],
		reviewCursor: null,
		ratingSummary: { score: null, count: 0, histogram: null },
		friends: null,
		hasCommunityContent: false,
		canonicalUrl: 'https://test.invalid/title',
		today: '2026-12-21'
	};
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const { head, body } = render(ItemPage as any, { props: { data: props } });
	return head + body;
}
async function castHtml(data: Record<string, unknown>) {
	scope.url = new URL('https://test.invalid/cast/287-quiet-iron');
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const { head, body } = render(CastPage as any, { props: { data } });
	return head + body;
}
const html: Partial<Record<PageName, (data: Record<string, unknown>) => Promise<string>>> = {
	'movie (popular)': titleHtml,
	'movie (modest)': titleHtml,
	tv: titleHtml,
	cast: castHtml
};

// Recorded on 8e0fa13 (CATALOG_RECORD=1 prints them): page data as Kit serializes
// it, and the rendered HTML. Only the cast data changed since, on purpose: the same
// credits in the same order without their ranking inputs (8e0fa13: fde5d5ee0392ed61).
const EXPECTED: Record<PageName, { data: string; html?: string }> = {
	'movie (popular)': { data: '34b38db7636aeed7', html: '987ec0f571abdc51' },
	'movie (modest)': { data: 'abe0f37bbea8f976', html: 'a6da1673ce3ed8e6' },
	tv: { data: '7f373f7ea7f2d50b', html: '915ec2abbbdde21a' },
	'tv videos': { data: '89c1ec06666acc59' },
	'tv season': { data: 'c80b0c502fb5d8ff' },
	cast: { data: 'fa409e22b946ff83', html: '844adff6c0774d93' },
	'record metadata': { data: 'd407ceafc28819b7' },
	mix: { data: 'b887a9687cd3694b' },
	'artwork editor': { data: '53a1512bb6876d47' }
};

describe('anonymous catalog output parity', () => {
	it('keeps the cached title small, and a full entry cached before stays readable', async () => {
		const tmdb = await isolate();
		const compact = await settle(await pages['movie (popular)'](tmdb));
		await Promise.all(caches.cache.put.mock.results.map((result) => result.value));
		const [[url, entry]] = [...caches.entries];
		expect(entry.body.byteLength).toBeLessThan(bodies['movie/550'].length / 3);
		// What 8e0fa13 stored: the whole response.
		entry.body = new TextEncoder().encode(
			JSON.stringify({ ...(fixtures['movie/550'] as object), fetchedAt: 1 })
		).buffer as ArrayBuffer;
		caches.entries.set(url, entry);
		const legacy = await settle(await pages['movie (popular)'](await isolate()));
		expect(fetcher).toHaveBeenCalledTimes(1);
		expect(uneval(legacy)).toBe(uneval(compact));
	});

	it.each(Object.keys(pages) as PageName[])(
		'%s: same data and HTML from a fill, a warm isolate and a cold isolate',
		{ timeout: 60_000 },
		async (name) => {
			const filled = await settle(await pages[name](await isolate()));
			const warm = await settle(await pages[name](await import('./tmdb.server')));
			await Promise.all(caches.cache.put.mock.results.map((result) => result.value));
			const calls = fetcher.mock.calls.length;
			const cold = await settle(await pages[name](await isolate()));
			expect(fetcher).toHaveBeenCalledTimes(calls);
			const observed = { data: hash(uneval(filled)) } as { data: string; html?: string };
			expect(hash(uneval(warm))).toBe(observed.data);
			expect(hash(uneval(cold))).toBe(observed.data);
			const renderPage = html[name];
			if (renderPage) {
				observed.html = hash(await renderPage(filled));
				expect(hash(await renderPage(cold))).toBe(observed.html);
			}
			if (process.env.CATALOG_RECORD === '1')
				process.stderr.write(`RECORD '${name}': ${JSON.stringify(observed)},\n`);
			else expect(observed).toEqual(EXPECTED[name]);
		}
	);
});

const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];
async function measure(runs: number, run: () => unknown) {
	const times: number[] = [];
	for (let index = 0; index < runs; index++) {
		const start = performance.now();
		await run();
		times.push(performance.now() - start);
	}
	return median(times);
}

const BENCHED: PageName[] = [
	'movie (popular)',
	'movie (modest)',
	'tv',
	'tv videos',
	'tv season',
	'cast'
];

describe.runIf(BENCH)('anonymous catalog cost', () => {
	it('prints warmed medians', { timeout: 300_000 }, async () => {
		const rows: string[] = [];
		for (const name of BENCHED) {
			const load = pages[name];
			let tmdb = await isolate();
			const data = await settle(await load(tmdb));
			await Promise.all(caches.cache.put.mock.results.map((result) => result.value));
			const stored = [...caches.entries.values()].reduce(
				(total, entry) => total + entry.body.byteLength,
				0
			);
			// Fill: parse the provider response, build and store the cache entry.
			const fillTimes: number[] = [];
			for (let index = 0; index < 40; index++) {
				caches.entries.clear();
				const fresh = await isolate();
				const start = performance.now();
				await load(fresh);
				await Promise.all(caches.cache.put.mock.results.map((result) => result.value));
				if (index >= 10) fillTimes.push(performance.now() - start);
				caches.cache.put.mockClear();
			}
			for (let index = 0; index < 30; index++) await load(tmdb);
			const warm = await measure(300, () => load(tmdb));
			// Cold isolate: read and parse from the data-center cache, then build the page.
			const coldTimes: number[] = [];
			for (let index = 0; index < 60; index++) {
				tmdb = await isolate();
				const start = performance.now();
				await load(tmdb);
				if (index >= 10) coldTimes.push(performance.now() - start);
			}
			const serialized = uneval(data);
			for (let index = 0; index < 30; index++) uneval(data);
			const serialize = await measure(300, () => uneval(data));
			const renderPage = html[name];
			let renderMs = NaN;
			let htmlBytes = 0;
			if (renderPage) {
				htmlBytes = (await renderPage(data)).length;
				for (let index = 0; index < 30; index++) await renderPage(data);
				renderMs = await measure(150, () => renderPage(data));
			}
			rows.push(
				`| ${name} | ${(stored / 1024).toFixed(1)} | ${median(fillTimes).toFixed(3)} | ${median(coldTimes).toFixed(3)} | ${warm.toFixed(3)} | ${(serialized.length / 1024).toFixed(1)} | ${serialize.toFixed(3)} | ${htmlBytes ? (htmlBytes / 1024).toFixed(1) : '-'} | ${renderPage ? renderMs.toFixed(3) : '-'} |`
			);
			caches.entries.clear();
		}
		process.stderr.write(
			[
				'| page | cached KB | fill ms | cold isolate load ms | warm load ms | page data KB | serialize ms | HTML KB | render ms |',
				'| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
				...rows,
				''
			].join('\n')
		);
		expect(rows).toHaveLength(BENCHED.length);
	});
});
