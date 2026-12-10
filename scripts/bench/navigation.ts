#!/usr/bin/env node
/**
 * Times client-side navigations (the `__data.json` request SvelteKit makes when
 * a link is clicked) and shows where the server spent the time, from the
 * `Server-Timing` header. "first" is when the page can render; "end" is when
 * streamed parts (friends) have arrived.
 *
 *   node scripts/bench/navigation.ts http://127.0.0.1:5173 [--runs 5] [--gap 0] [--cookie "$(cat .wrangler/bench-cookie.txt)"]
 *
 * With `--cookie` the requests are signed in: locally, `signed-in.ts` makes a
 * fake session for the benchmark viewer. Against production, send no cookie.
 * `--gap` waits between requests (ms), as a person reading the page would, so
 * one page's streamed work does not queue the next page's queries.
 */
import { parseArgs } from 'node:util';
import { heavyDid } from './accounts.ts';

const { values: args, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		runs: { type: 'string', default: '5' },
		gap: { type: 'string', default: '0' },
		cookie: { type: 'string' },
		movie: { type: 'string', default: '2' },
		actor: { type: 'string', default: heavyDid(0) }
	}
});
const origin = positionals[0] ?? 'http://127.0.0.1:5173';
const RUNS = Number(args.runs);
const GAP = Number(args.gap);
const pause = () => new Promise((resolve) => setTimeout(resolve, GAP));
const actor = args.actor;

// `x-sveltekit-invalidated` names the route's nodes that rerun: the root layout
// keeps its data on a client-side navigation.
const pages: [string, string, string][] = [
	['home', '/', '01'],
	['film', `/movie/${args.movie}`, '01'],
	['profile', `/profile/${actor}`, '011'],
	['profile, reviews tab', `/profile/${actor}?tab=reviews`, '001'],
	['profile, watchlist tab', `/profile/${actor}?tab=watchlist`, '001'],
	['diary', `/profile/${actor}/diary`, '011']
];

function dataUrl(path: string, invalidated: string) {
	const url = new URL(path, origin);
	url.pathname = `${url.pathname.replace(/\/$/, '')}/__data.json`;
	url.searchParams.set('x-sveltekit-invalidated', invalidated);
	return url;
}

function parseServerTiming(header: string | null) {
	const steps = new Map<string, number>();
	for (const entry of header?.split(',') ?? []) {
		const [name, ...params] = entry.trim().split(';');
		const dur = params.find((param) => param.trim().startsWith('dur='));
		if (name && dur) steps.set(name.trim(), Number(dur.trim().slice(4)));
	}
	return steps;
}

async function navigate(url: URL) {
	const start = performance.now();
	const response = await fetch(url, { headers: args.cookie ? { cookie: args.cookie } : {} });
	const reader = response.body!.getReader();
	let first: number | undefined;
	for (;;) {
		const { done } = await reader.read();
		first ??= performance.now() - start;
		if (done) break;
	}
	if (!response.ok) throw new Error(`${url}: ${response.status}`);
	return {
		first: first!,
		end: performance.now() - start,
		steps: parseServerTiming(response.headers.get('server-timing'))
	};
}

const median = (values: number[]) =>
	[...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

console.log(`${origin}, ${args.cookie ? 'signed in' : 'signed out'}, median of ${RUNS}`);
console.log('| page | first ms | end ms | server steps (median ms) |');
console.log('| --- | ---: | ---: | --- |');
for (const [name, path, invalidated] of pages) {
	const url = dataUrl(path, invalidated);
	// The first load compiles the route and warms caches.
	await navigate(url);
	const runs = [];
	for (let run = 0; run < RUNS; run++) {
		await pause();
		runs.push(await navigate(url));
	}
	const names = [...new Set(runs.flatMap((run) => [...run.steps.keys()]))];
	const steps = names
		.map((step) => [step, median(runs.map((run) => run.steps.get(step) ?? 0))] as const)
		.filter(([step, ms]) => step === 'total' || ms >= 1)
		.map(([step, ms]) => `${step} ${ms.toFixed(0)}`)
		.join(', ');
	console.log(
		`| ${name} | ${median(runs.map((run) => run.first)).toFixed(0)} | ${median(runs.map((run) => run.end)).toFixed(0)} | ${steps} |`
	);
}
