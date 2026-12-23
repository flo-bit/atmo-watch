#!/usr/bin/env node
/**
 * Rows read, time and query plan of every written-review query shape, against
 * the LOCAL Wrangler D1 after `seed.ts`. Rows read come from D1's own
 * `meta.rows_read`, which is what production bills.
 *
 *   node scripts/bench/written.ts                 # every shape
 *   node scripts/bench/written.ts --burst 20000   # first add an import burst
 *   node scripts/bench/written.ts --plans         # plus EXPLAIN QUERY PLAN
 *   node scripts/bench/written.ts --json out.json
 *   node scripts/bench/written.ts --costs         # index build and write costs only
 *
 * `--burst N` adds N reviews without text from one synthetic account, newer
 * than everything else: what a Letterboxd import looks like to the feeds.
 * `seed.ts --clear` removes them again.
 */
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { openLocal } from './local-db.ts';
import { BENCH_PREFIX, heavyDid, viewerFollows } from './accounts.ts';

const { values: args } = parseArgs({
	options: {
		plans: { type: 'boolean', default: false },
		burst: { type: 'string' },
		runs: { type: 'string', default: '5' },
		json: { type: 'string' },
		costs: { type: 'boolean', default: false }
	}
});
const RUNS = Number(args.runs);

type Captured = { sql: string; bindings: unknown[]; ms: number; rowsRead: number };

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
				if (key === 'all' || key === 'first' || key === 'run') {
					return async (...rest: unknown[]) => {
						const start = performance.now();
						// `first` has no meta, so read it through `all`.
						const result = await target.all();
						const ms = performance.now() - start;
						sink.captured.push({ sql, bindings, ms, rowsRead: result.meta?.rows_read ?? NaN });
						if (key === 'first') {
							const row = (result.results[0] ?? null) as Record<string, unknown> | null;
							return rest.length && row ? row[rest[0] as string] : row;
						}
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

const WRITTEN = 'watch.atmo.review.listWrittenRecords';
const HEAVY = heavyDid(0);
const film = (id: string) => ({
	identifiersTmdbId: id,
	creativeWorkType: 'movie',
	profiles: 'true'
});

type Params = Record<string, string | number>;
/** `next`: follow the cursor once and measure the second page. */
const cases: Array<{ name: string; method: string; params: Params; next?: boolean }> = [
	{
		name: 'recent feed p1 (50)',
		method: WRITTEN,
		params: { limit: 50, order: 'desc', profiles: 'true' }
	},
	{
		name: 'recent feed p2 (50)',
		method: WRITTEN,
		params: { limit: 50, order: 'desc', profiles: 'true' },
		next: true
	},
	{
		name: 'film recent p1 (popular)',
		method: WRITTEN,
		params: { ...film('1'), limit: 12, order: 'desc' }
	},
	{
		name: 'film recent p2 (popular)',
		method: WRITTEN,
		params: { ...film('1'), limit: 12, order: 'desc' },
		next: true
	},
	{
		name: 'film most liked (popular)',
		method: WRITTEN,
		params: { ...film('1'), limit: 6, sort: 'likesCount', order: 'desc', likesCountMin: 1 }
	},
	{
		name: 'film recent p1 (rare)',
		method: WRITTEN,
		params: { ...film('11000'), limit: 12, order: 'desc' }
	},
	{
		name: 'film most liked (rare)',
		method: WRITTEN,
		params: { ...film('11000'), limit: 6, sort: 'likesCount', order: 'desc', likesCountMin: 1 }
	},
	{
		name: 'profile written p1 (heavy)',
		method: WRITTEN,
		params: { actor: HEAVY, limit: 30, order: 'desc', profiles: 'true' }
	},
	{
		name: 'profile written p2 (heavy)',
		method: WRITTEN,
		params: { actor: HEAVY, limit: 30, order: 'desc', profiles: 'true' },
		next: true
	},
	{
		name: 'friends written (2,500)',
		method: 'watch.atmo.review.listWrittenByActors',
		params: {
			actors: viewerFollows().join(','),
			limit: 3,
			order: 'desc',
			profiles: 'true',
			hydrateLikes: 50
		}
	}
];

const median = (values: number[]) =>
	[...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

async function addBurst(db: D1Database, count: number) {
	const did = `${BENCH_PREFIX}import0000`;
	const newest = await db
		.prepare('SELECT MAX(time_us) AS t FROM records_review')
		.first<{ t: number }>();
	const start = (newest?.t ?? 0) + 1;
	const began = performance.now();
	let written = 0;
	for (let offset = 0; offset < count; offset += 2_000) {
		const chunk = Array.from({ length: Math.min(2_000, count - offset) }, (_, i) => {
			const n = offset + i;
			const tmdbId = 1 + (n % 12_000);
			return {
				uri: `at://${did}/social.popfeed.feed.review/import${String(n).padStart(7, '0')}`,
				rkey: `import${String(n).padStart(7, '0')}`,
				time_us: start + n,
				record: JSON.stringify({
					$type: 'social.popfeed.feed.review',
					identifiers: { tmdbId: String(tmdbId) },
					creativeWorkType: 'movie',
					title: `Film ${tmdbId}`,
					rating: 1 + (n % 10),
					createdAt: '2026-12-08T12:00:00.000Z',
					text: n % 3 === 0 ? '' : n % 3 === 1 ? ' \n\t' : undefined,
					tags: []
				})
			};
		});
		const result = await db
			.prepare(
				`INSERT OR REPLACE INTO records_review (uri, did, rkey, cid, record, time_us, indexed_at)
				 SELECT json_extract(value, '$.uri'), ?, json_extract(value, '$.rkey'), 'bafyreibench',
				        json_extract(value, '$.record'), json_extract(value, '$.time_us'), ?
				   FROM json_each(?)`
			)
			.bind(did, start, JSON.stringify(chunk))
			.run();
		written += result.meta.rows_written;
	}
	await db.prepare('PRAGMA optimize').run();
	console.log(
		`Burst: ${count} reviews without text in ${(performance.now() - began).toFixed(0)} ms, ${written} rows written (${(written / count).toFixed(1)} per review).`
	);
}

/**
 * What the indexes cost: building each one on the seeded table, and the rows
 * written per ingested review and per like-count change. The probe rows are
 * removed again.
 */
async function measureCosts(db: D1Database, statements: string[]) {
	console.log('\n| index | build ms | rows read | rows written | database MB after |');
	console.log('| --- | ---: | ---: | ---: | ---: |');
	for (const statement of statements) {
		const name = /INDEX IF NOT EXISTS (\w+)/.exec(statement)![1];
		if (!name.includes('review')) continue;
		await db.prepare(`DROP INDEX IF EXISTS ${name}`).run();
		const start = performance.now();
		const { meta } = await db.prepare(statement).run();
		console.log(
			`| ${name} | ${(performance.now() - start).toFixed(0)} | ${meta.rows_read} | ${meta.rows_written} | ${(meta.size_after / 1e6).toFixed(1)} |`
		);
	}
	const did = `${BENCH_PREFIX}probe0000`;
	const COUNT = 1_000;
	const probe = async (text: string, tag: string) => {
		const chunk = Array.from({ length: COUNT }, (_, n) => ({
			rkey: `${tag}${n}`,
			record: JSON.stringify({
				$type: 'social.popfeed.feed.review',
				identifiers: { tmdbId: String(1 + n) },
				creativeWorkType: 'movie',
				rating: 7,
				createdAt: '2026-12-08T12:00:00.000Z',
				text
			})
		}));
		const start = performance.now();
		const { meta } = await db
			.prepare(
				`INSERT INTO records_review (uri, did, rkey, cid, record, time_us, indexed_at)
				 SELECT 'at://' || ?1 || '/social.popfeed.feed.review/' || json_extract(value, '$.rkey'), ?1,
				        json_extract(value, '$.rkey'), 'bafyreibench', json_extract(value, '$.record'), 1, 1
				   FROM json_each(?2)`
			)
			.bind(did, JSON.stringify(chunk))
			.run();
		return { ms: performance.now() - start, written: meta.rows_written / COUNT };
	};
	const plain = await probe('', 'plain');
	const text = await probe('Thoughts on this film.', 'text');
	const likeStart = performance.now();
	const like = await db
		.prepare(
			`UPDATE records_review SET count_like = count_like + 1 WHERE did = ? AND rkey LIKE 'text%'`
		)
		.bind(did)
		.run();
	const likeMs = performance.now() - likeStart;
	await db.prepare('DELETE FROM records_review WHERE did = ?').bind(did).run();
	console.log('\n| write (1,000 rows in one statement) | rows written each | ms |');
	console.log('| --- | ---: | ---: |');
	console.log(`| ingest a review without text | ${plain.written} | ${plain.ms.toFixed(0)} |`);
	console.log(`| ingest a written review | ${text.written} | ${text.ms.toFixed(0)} |`);
	console.log(
		`| like count change on a written review | ${like.meta.rows_written / COUNT} | ${likeMs.toFixed(0)} |`
	);
}

async function main() {
	const local = await openLocal();
	try {
		if (args.costs) {
			const { watchIndexStatements } = local.module;
			await measureCosts(local.db, watchIndexStatements(local.db as never));
			return;
		}
		if (args.burst) await addBurst(local.db, Number(args.burst));
		const counts = await local.db
			.prepare(
				`SELECT COUNT(*) AS total,
				        SUM(TRIM(COALESCE(json_extract(record, '$.text'), ''), CHAR(9, 10, 13, 32)) <> '') AS written
				   FROM records_review`
			)
			.first<{ total: number; written: number }>();
		console.log(`Reviews: ${counts!.total}, written: ${counts!.written}`);
		const indexes = await local.db
			.prepare(
				`SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_watch_review%' ORDER BY name`
			)
			.all<{ name: string }>();
		console.log(`Watch review indexes: ${indexes.results.map((row) => row.name).join(', ')}`);

		const sink = { captured: [] as Captured[] };
		const contrail = local.module.createLocalContrail(recording(local.db, sink));
		const results: Array<Record<string, string | number>> = [];
		for (const entry of cases) {
			let params: Params = entry.params;
			if (entry.next) {
				const first = (await contrail.xrpc(entry.method, params)) as { cursor?: string };
				if (!first.cursor) {
					console.log(`${entry.name}: no second page`);
					continue;
				}
				params = { ...params, cursor: first.cursor };
			}
			const totals: number[] = [];
			let last: Captured[] = [];
			let records = 0;
			for (let run = 0; run < RUNS + 1; run++) {
				sink.captured = [];
				const start = performance.now();
				const data = (await contrail.xrpc(entry.method, params)) as { records: unknown[] };
				if (run > 0) totals.push(performance.now() - start);
				last = sink.captured;
				records = data.records.length;
			}
			// The page query is the first statement on the reviews table.
			const page = last.find((item) => /FROM records_review r/.test(item.sql)) ?? last[0];
			results.push({
				name: entry.name,
				records,
				pageRowsRead: page.rowsRead,
				totalRowsRead: last.reduce((sum, item) => sum + item.rowsRead, 0),
				medianMs: Number(median(totals).toFixed(1)),
				statements: last.length
			});
			if (args.plans) {
				const plan = await local.db
					.prepare(`EXPLAIN QUERY PLAN ${page.sql}`)
					.bind(...page.bindings)
					.all<{ detail: string }>();
				console.log(`\n### ${entry.name}`);
				console.log(`-- ${page.sql.replace(/\s+/g, ' ').replace(/CHAR\([^)]*\)/, 'CHAR(…)')}`);
				for (const row of plan.results) console.log(`   ${row.detail}`);
			}
		}
		console.log('\n| query | records | page rows read | all rows read | median ms | statements |');
		console.log('| --- | ---: | ---: | ---: | ---: | ---: |');
		for (const row of results) {
			console.log(
				`| ${row.name} | ${row.records} | ${row.pageRowsRead} | ${row.totalRowsRead} | ${row.medianMs} | ${row.statements} |`
			);
		}
		if (args.json) writeFileSync(args.json, JSON.stringify({ counts, results }, null, '\t'));
	} finally {
		await local.dispose();
	}
}

await main();
