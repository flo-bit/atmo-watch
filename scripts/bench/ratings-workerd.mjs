// pnpm build && node scripts/bench/ratings-workerd.mjs
// Exercise the actual streaming route in Wrangler's local workerd. No remote bindings.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

const fromWrangler = createRequire(import.meta.resolve('wrangler'));
const { Miniflare, convertV4MiniflareOptions } = fromWrangler('miniflare');
const { build } = fromWrangler('esbuild');
const bundle = await build({
	entryPoints: ['.svelte-kit/cloudflare/_worker.js'],
	bundle: true,
	write: false,
	format: 'esm',
	logOverride: { 'ignored-bare-import': 'silent' },
	platform: 'neutral',
	mainFields: ['module', 'main'],
	conditions: ['workerd', 'worker', 'browser'],
	external: ['node:*', 'cloudflare:*'],
	loader: { '.wasm': 'binary' }
});
const movie = {
	id: 550,
	title: 'Stream test',
	release_date: '1999-01-01',
	external_ids: { imdb_id: 'tt0137523' },
	vote_count: 1,
	vote_average: 8,
	genres: [],
	credits: { crew: [], cast: [] },
	images: { logos: [], backdrops: [] },
	recommendations: { results: [] },
	videos: { results: [] },
	'watch/providers': { results: {} }
};
let calls = 0;
const firstStarted = Promise.withResolvers();
const secondStarted = Promise.withResolvers();
const release = Promise.withResolvers();
const ownerRelease = Promise.withResolvers();
const mf = new Miniflare(
	convertV4MiniflareOptions({
		modules: true,
		script: bundle.outputFiles[0].text,
		compatibilityDate: '2026-08-11',
		compatibilityFlags: ['nodejs_compat'],
		cf: false,
		host: '127.0.0.1',
		d1Databases: ['DB'],
		kvNamespaces: ['MEDIA_CACHE', 'OAUTH_SESSIONS', 'OAUTH_STATES'],
		bindings: {
			TMDB_ACCESS_TOKEN: 'fixture',
			OMDB_API_KEY: 'fixture',
			COOKIE_SECRET: 'fixture'.repeat(10),
			ORIGIN: 'http://127.0.0.1:5173'
		},
		outboundService: async (req) => {
			const url = new URL(req.url);
			if (url.hostname === 'api.themoviedb.org' && url.pathname === '/3/movie/550')
				return Response.json(movie);
			if (url.hostname === 'api.themoviedb.org' && url.pathname === '/3/movie/551')
				return Response.json({ ...movie, id: 551, external_ids: {} });
			assert.equal(url.hostname, 'www.omdbapi.com');
			assert.equal(url.searchParams.get('i'), 'tt0137523');
			const call = ++calls;
			console.log('OMDb request', call, Date.now());
			if (call === 1) firstStarted.resolve();
			if (call === 2) secondStarted.resolve();
			await (call === 1 ? ownerRelease : release).promise;
			return Response.json({
				Response: 'True',
				imdbVotes: `${call},234,567`,
				Ratings: [{ Source: 'Internet Movie Database', Value: '8.8/10' }]
			});
		}
	})
);
try {
	const url = new URL('/movie/550', await mf.ready);
	const warm = await fetch(new URL('/movie/551', url));
	assert.equal(warm.status, 200);
	await warm.text();
	const owner = new AbortController();
	const other = AbortSignal.timeout(6000);
	const first = await fetch(url, {
		signal: owner.signal,
		headers: { 'accept-encoding': 'identity' }
	});
	console.log('SSR headers', Date.now());
	assert.equal(first.status, 200);
	const reader = first.body.getReader();
	const decoder = new TextDecoder();
	let ssr = '';
	while (!ssr.includes('Stream test')) {
		const chunk = await reader.read();
		assert.ok(!chunk.done, 'expected title before ratings');
		ssr += decoder.decode(chunk.value, { stream: true });
	}
	await Promise.race([
		firstStarted.promise,
		delay(2000, null, { ref: false }).then(() => assert.fail('OMDb not reached'))
	]);
	const second = await fetch(url, { signal: other, headers: { 'accept-encoding': 'identity' } });
	console.log('second headers', Date.now());
	assert.equal(second.status, 200);
	const body = second.text();
	await Promise.race([secondStarted.promise, delay(250)]);
	owner.abort();
	await assert.rejects(
		async () => {
			while (!(await reader.read()).done) {
				/* drain already buffered chunks */
			}
		},
		{ name: 'AbortError' }
	);
	console.log('owner disconnected', Date.now());
	await delay(80);
	release.resolve();
	const html = await body;
	console.log('second stream complete', Date.now());
	assert.equal(calls, 2, 'each cold request must own its own fetch');
	assert.match(html, /2,234,567/);
	assert.doesNotMatch(html, /1,234,567/);
	const third = await fetch(url, { signal: other });
	const cached = await third.text();
	assert.match(cached, /2,234,567/);
	assert.equal(calls, 2, 'a settled KV hit must not fetch again');
	console.log(
		'PASS: owner aborted after SSR; concurrent same-title stream completed with its own rating; third request hit KV (2 OMDb reads).'
	);
} finally {
	ownerRelease.resolve();
	release.resolve();
	await mf.dispose();
}
