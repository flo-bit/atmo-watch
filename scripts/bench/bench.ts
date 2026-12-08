#!/usr/bin/env node
/**
 * Times Watch's custom Contrail queries against the LOCAL Wrangler D1 after
 * `seed.ts`, and prints each statement's query plan.
 *
 *   node scripts/bench/bench.ts            # timings
 *   node scripts/bench/bench.ts --plans    # plus EXPLAIN QUERY PLAN per statement
 *   node scripts/bench/bench.ts --only diary
 *   node scripts/bench/bench.ts --direct   # Node SQLite on a copy of the local D1 file
 */
import { parseArgs } from 'node:util';
import { openLocal } from './local-db.ts';
import { heavyDid, lightDid, viewerFollows } from './accounts.ts';

const { values: args } = parseArgs({
	options: {
		plans: { type: 'boolean', default: false },
		direct: { type: 'boolean', default: false },
		runs: { type: 'string', default: '5' },
		only: { type: 'string' }
	}
});
const RUNS = Number(args.runs);

type Captured = { sql: string; bindings: unknown[]; ms: number };

/** Records every statement a handler runs, with its own D1 time. */
function recording(db: D1Database, sink: { captured: Captured[] }): D1Database {
	const wrap = (
		statement: D1PreparedStatement,
		sql: string,
		bindings: unknown[]
	): D1PreparedStatement =>
		new Proxy(statement, {
			get(target, key) {
				if (key === 'bind') {
					return (...values: unknown[]) => wrap(target.bind(...values), sql, values);
				}
				if (key === 'all' || key === 'first' || key === 'run' || key === 'raw') {
					return async (...rest: unknown[]) => {
						const start = performance.now();
						// eslint-disable-next-line @typescript-eslint/no-explicit-any
						const result = await (target as any)[key](...rest);
						sink.captured.push({ sql, bindings, ms: performance.now() - start });
						return result;
					};
				}
				const value = Reflect.get(target, key);
				return typeof value === 'function' ? value.bind(target) : value;
			}
		});
	return new Proxy(db, {
		get(target, key) {
			if (key === 'prepare') return (sql: string) => wrap(target.prepare(sql), sql, []);
			const value = Reflect.get(target, key);
			return typeof value === 'function' ? value.bind(target) : value;
		}
	});
}

const HEAVY = heavyDid(0);
const LIGHT = lightDid(7);
const follows = viewerFollows();

const cases: Array<{
	name: string;
	method: string;
	params: Record<string, string | string[] | number>;
}> = [
	{ name: 'getProfile (heavy)', method: 'watch.atmo.getProfile', params: { actor: HEAVY } },
	{
		name: 'diary p1 (heavy)',
		method: 'watch.atmo.review.listDiary',
		params: { actor: HEAVY, limit: 50 }
	},
	{
		// Film page: the heavy viewer's own logs and list items of one title.
		name: 'film state: reviews (heavy viewer)',
		method: 'watch.atmo.review.listRecords',
		params: { actor: HEAVY, creativeWorkType: 'movie', identifiersTmdbId: '1', limit: 100 }
	},
	{
		name: 'film state: list items (heavy viewer)',
		method: 'watch.atmo.listItem.listRecords',
		params: { actor: HEAVY, creativeWorkType: 'movie', identifiersTmdbId: '1', limit: 200 }
	},
	{
		name: 'diary deep page (heavy)',
		method: 'watch.atmo.review.listDiary',
		// Keyset cursor at 2016-01-01 (julianday 2457388.5), years into the history.
		params: { actor: HEAVY, limit: 50, cursor: btoa(JSON.stringify([2457388.5, 'at://~'])) }
	},
	{
		name: 'diary p1 (light)',
		method: 'watch.atmo.review.listDiary',
		params: { actor: LIGHT, limit: 50 }
	},
	{
		name: 'profile films date p1',
		method: 'watch.atmo.review.getProfileFilms',
		params: { actor: HEAVY, sort: 'date', limit: 60 }
	},
	{
		name: 'profile films rating p1',
		method: 'watch.atmo.review.getProfileFilms',
		params: { actor: HEAVY, sort: 'rating', limit: 60 }
	},
	{
		name: 'profile films date p50',
		method: 'watch.atmo.review.getProfileFilms',
		params: { actor: HEAVY, sort: 'date', limit: 60, cursor: '2940' }
	},
	{
		name: 'profile stats',
		method: 'watch.atmo.review.getProfileStats',
		params: { actor: HEAVY, year: '2026' }
	},
	{
		name: 'profile watchlist p1',
		method: 'watch.atmo.listItem.getProfileWatchlist',
		params: { actor: HEAVY, limit: 60 }
	},
	{
		name: 'home watchlist (8)',
		method: 'watch.atmo.listItem.getProfileWatchlist',
		params: { actor: HEAVY, limit: 8 }
	},
	{
		name: 'rating summary (popular)',
		method: 'watch.atmo.review.getRatingSummary',
		params: { creativeWorkType: 'movie', tmdbId: 1 }
	},
	{
		name: 'rating summary (rare)',
		method: 'watch.atmo.review.getRatingSummary',
		params: { creativeWorkType: 'movie', tmdbId: 11_000 }
	},
	{ name: 'top rated', method: 'watch.atmo.review.getTopRated', params: {} },
	{
		name: 'community presence',
		method: 'watch.atmo.review.getCommunityPresence',
		params: { creativeWorkType: 'movie', tmdbId: 1 }
	},
	{
		name: 'friends activity (2,500)',
		method: 'watch.atmo.review.listActivity',
		params: { actors: follows.join(','), limit: 12 }
	},
	{
		name: 'film friends (2,500, popular title)',
		method: 'watch.atmo.review.listMediaFriends',
		params: { actors: follows.join(','), creativeWorkType: 'movie', tmdbId: 2 }
	},
	{
		name: 'film friends (2,500, rare title)',
		method: 'watch.atmo.review.listMediaFriends',
		params: { actors: follows.join(','), creativeWorkType: 'movie', tmdbId: 11_000 }
	},
	{
		name: 'profile liked p1',
		method: 'watch.atmo.listItem.getProfileLiked',
		params: { actor: HEAVY, limit: 60 }
	},
	{
		name: 'friends written reviews (2,500)',
		method: 'watch.atmo.review.listWrittenByActors',
		params: {
			actors: follows.join(','),
			limit: 3,
			order: 'desc',
			profiles: 'true',
			hydrateLikes: 50
		}
	},
	{
		name: 'film page reviews',
		method: 'watch.atmo.review.listWrittenRecords',
		params: {
			identifiersTmdbId: '1',
			creativeWorkType: 'movie',
			limit: 12,
			order: 'desc',
			profiles: 'true'
		}
	},
	{
		name: 'profile lists (heavy)',
		method: 'watch.atmo.list.listRecords',
		params: { actor: HEAVY, limit: 200, order: 'desc', itemsCountMin: 1, hydrateItems: 10 }
	},
	{
		name: 'list items (liked, 300)',
		method: 'watch.atmo.listItem.listRecords',
		params: { listUri: '__LIKED__', limit: 200 }
	},
	{
		name: 'profile reviews tab',
		method: 'watch.atmo.review.listWrittenRecords',
		params: { actor: HEAVY, limit: 30, order: 'desc', profiles: 'true' }
	},
	{
		name: 'reviews listRecords p1 (heavy)',
		method: 'watch.atmo.review.listRecords',
		params: { actor: HEAVY, limit: 200 }
	}
];

function median(values: number[]) {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)];
}

async function main() {
	const local = await openLocal({ direct: args.direct });
	try {
		const liked = await local.db
			.prepare(
				`SELECT uri FROM records_list WHERE did = ? AND json_extract(record, '$.listType') = 'liked'`
			)
			.bind(HEAVY)
			.first<{ uri: string }>();
		const sink = { captured: [] as Captured[] };
		const contrail = local.module.createLocalContrail(recording(local.db, sink));
		const results: Array<{
			name: string;
			median: number;
			min: number;
			sqlMedian: number;
			cpuMedian: number;
			cpuMin: number;
			statements: number;
		}> = [];
		for (const entry of cases) {
			if (args.only && !entry.name.includes(args.only)) continue;
			const params = Object.fromEntries(
				Object.entries(entry.params).map(([key, value]) => [
					key,
					value === '__LIKED__' ? liked!.uri : value
				])
			);
			const totals: number[] = [];
			const sqlTotals: number[] = [];
			const cpuTotals: number[] = [];
			let last: Captured[] = [];
			for (let run = 0; run < RUNS + 1; run++) {
				const captured: Captured[] = [];
				sink.captured = captured;
				const cpuStart = process.cpuUsage();
				const start = performance.now();
				await contrail.xrpc(entry.method, params);
				const total = performance.now() - start;
				const cpu = process.cpuUsage(cpuStart);
				// First run warms caches and the planner.
				if (run > 0) {
					totals.push(total);
					sqlTotals.push(captured.reduce((sum, item) => sum + item.ms, 0));
					cpuTotals.push((cpu.user + cpu.system) / 1000);
				}
				last = captured;
			}
			const heavy = last.filter((item) => item.ms > 2);
			results.push({
				name: entry.name,
				median: median(totals),
				min: Math.min(...totals),
				sqlMedian: median(sqlTotals),
				cpuMedian: median(cpuTotals),
				cpuMin: Math.min(...cpuTotals),
				statements: last.length
			});
			if (args.plans) {
				console.log(`\n### ${entry.name}`);
				for (const item of heavy.length ? heavy : last.slice(-1)) {
					const plan = await local.db
						.prepare(`EXPLAIN QUERY PLAN ${item.sql}`)
						.bind(...item.bindings)
						.all<{ detail: string; id: number; parent: number }>();
					console.log(
						`-- ${item.ms.toFixed(1)} ms: ${item.sql.replace(/\s+/g, ' ').slice(0, 140)}…`
					);
					const depth = new Map<number, number>([[0, -1]]);
					for (const row of plan.results) {
						const level = (depth.get(row.parent) ?? 0) + 1;
						depth.set(row.id, level);
						console.log(`   ${'  '.repeat(level)}${row.detail}`);
					}
				}
			}
		}
		// In --direct mode SQLite runs in this process, so CPU time is the query's
		// own cost and holds steady when the machine is busy.
		console.log('\n| query | median ms | min ms | SQL ms | CPU ms | min CPU ms | statements |');
		console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
		for (const row of results) {
			console.log(
				`| ${row.name} | ${row.median.toFixed(1)} | ${row.min.toFixed(1)} | ${row.sqlMedian.toFixed(1)} | ${row.cpuMedian.toFixed(1)} | ${row.cpuMin.toFixed(1)} | ${row.statements} |`
			);
		}
	} finally {
		await local.dispose();
	}
}

await main();
