#!/usr/bin/env node
/**
 * Times public page loads end to end against a running local dev server
 * (`corepack pnpm dev`) after `seed.ts`.
 *
 *   node scripts/bench/pages.ts [origin] [--runs 5]
 */
import { parseArgs } from 'node:util';
import { heavyDid } from './accounts.ts';

const { values: args, positionals } = parseArgs({
	allowPositionals: true,
	options: { runs: { type: 'string', default: '5' } }
});
const origin = positionals[0] ?? 'http://127.0.0.1:5173';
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

console.log('| page | median ms | min ms |');
console.log('| --- | ---: | ---: |');
for (const [name, path] of pages) {
	const times: number[] = [];
	for (let run = 0; run <= RUNS; run++) {
		const start = performance.now();
		const response = await fetch(origin + path);
		await response.arrayBuffer();
		if (!response.ok) throw new Error(`${path}: ${response.status}`);
		// The first load compiles the route and warms caches.
		if (run > 0) times.push(performance.now() - start);
	}
	times.sort((a, b) => a - b);
	const median = times[Math.floor(times.length / 2)];
	console.log(`| ${name} | ${median.toFixed(0)} | ${times[0].toFixed(0)} |`);
}
