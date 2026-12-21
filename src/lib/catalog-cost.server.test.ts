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
const kitRequire = createRequire(createRequire(import.meta.url).resolve('@sveltejs/kit/package.json'));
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
	cast: (tmdb: Tmdb) => tmdb.getPersonPage(287)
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

// Recorded on 8e0fa13. Page data as Kit serializes it, and the rendered HTML.
const EXPECTED: Record<PageName, { data: string; html?: string }> = {
	'movie (popular)': { data: '', html: '' },
	'movie (modest)': { data: '', html: '' },
	tv: { data: '', html: '' },
	'tv videos': { data: '' },
	'tv season': { data: '' },
	cast: { data: '', html: '' }
};

describe('anonymous catalog output parity', () => {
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
			if (process.env.CATALOG_RECORD === '1') process.stderr.write(`RECORD '${name}': ${JSON.stringify(observed)},\n`);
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

describe.runIf(BENCH)('anonymous catalog cost', () => {
	it('prints warmed medians', { timeout: 300_000 }, async () => {
		const rows: string[] = [];
		for (const name of Object.keys(pages) as PageName[]) {
			const load = pages[name];
			let tmdb = await isolate();
			const data = await settle(await load(tmdb));
			await Promise.all(caches.cache.put.mock.results.map((result) => result.value));
			const stored = [...caches.entries.values()].reduce(
				(total, entry) => total + entry.body.byteLength,
				0
			);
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
				`| ${name} | ${(stored / 1024).toFixed(1)} | ${median(coldTimes).toFixed(3)} | ${warm.toFixed(3)} | ${(serialized.length / 1024).toFixed(1)} | ${serialize.toFixed(3)} | ${htmlBytes ? (htmlBytes / 1024).toFixed(1) : '-'} | ${renderPage ? renderMs.toFixed(3) : '-'} |`
			);
			caches.entries.clear();
		}
		process.stderr.write(
			[
				'| page | cached KB | cold isolate load ms | warm load ms | page data KB | serialize ms | HTML KB | render ms |',
				'| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
				...rows,
				''
			].join('\n')
		);
		expect(rows).toHaveLength(Object.keys(pages).length);
	});
});
