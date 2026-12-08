#!/usr/bin/env node
/**
 * Times public page loads end to end against running local dev servers
 * (`corepack pnpm dev`) after `seed.ts`. With two origins (e.g. main and a
 * branch, each with its own `.wrangler` state) requests alternate, so a busy
 * machine slows both alike.
 *
 *   node scripts/bench/pages.ts http://127.0.0.1:5173 [http://127.0.0.1:5174] [--runs 5]
 */
import { parseArgs } from 'node:util';
import { heavyDid } from './accounts.ts';

const { values: args, positionals } = parseArgs({
	allowPositionals: true,
	options: { runs: { type: 'string', default: '5' } }
});
const origins = positionals.length ? positionals : ['http://127.0.0.1:5173'];
const RUNS = Number(args.runs);
const heavy = heavyDid(0);

const pages = [
	['profile, films', `/profile/${heavy}`],
	['profile, films by rating, page 20', `/profile/${heavy}?tab=films&sort=rating&page=20`],
	['profile, watchlist', `/profile/${heavy}?tab=watchlist`],
	['diary', `/profile/${heavy}/diary`],
	['film page (276 reviews)', `/movie/2`],
	['home (signed out)', `/`]
];

async function time(url: string) {
	const start = performance.now();
	const response = await fetch(url);
	await response.arrayBuffer();
	if (!response.ok) throw new Error(`${url}: ${response.status}`);
	return performance.now() - start;
}

const median = (values: number[]) =>
	[...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

console.log(`| page | ${origins.map((origin) => `${origin} median / min ms`).join(' | ')} |`);
console.log(`| --- | ${origins.map(() => '---:').join(' | ')} |`);
for (const [name, path] of pages) {
	const times = origins.map(() => [] as number[]);
	// The first load compiles the route and warms caches.
	for (const origin of origins) await time(origin + path);
	for (let run = 0; run < RUNS; run++) {
		for (const [index, origin] of origins.entries()) times[index].push(await time(origin + path));
	}
	const cells = times.map(
		(values) => `${median(values).toFixed(0)} / ${Math.min(...values).toFixed(0)}`
	);
	console.log(`| ${name} | ${cells.join(' | ')} |`);
}
