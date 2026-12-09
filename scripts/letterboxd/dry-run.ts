#!/usr/bin/env node
/**
 * What re-running the Letterboxd import would do to an account, without
 * writing anything: runs the app's parser, matcher (against TMDB) and planner
 * on an export zip and a dump of the account's records.
 *
 *   node scripts/letterboxd/dry-run.ts --export export.zip --repo repo.json [--keys keys.json]
 *     [--cache /tmp/tmdb-cache.json] [--matches /tmp/matches.json] [--did did:plc:…] [--details]
 *
 * repo.json: `{ "<collection>": [{ "uri", "cid", "value" }] }` for the
 * review, list and listItem collections. keys.json: the record keys the
 * import wrote (`letterboxd_import_keys`), as a JSON array or one per line;
 * without it they are recomputed from the records (import keys are derived
 * from what a record holds). Needs TMDB_ACCESS_TOKEN or TMDB_API_KEY in
 * .env. `--details` lists titles of corrected matches and updated ratings
 * (never review text).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { runnerImport } from 'vite';

type Modules = typeof import('./modules.ts');

const { values: args } = parseArgs({
	options: {
		export: { type: 'string' },
		repo: { type: 'string' },
		keys: { type: 'string' },
		cache: { type: 'string' },
		did: { type: 'string' },
		matches: { type: 'string' },
		details: { type: 'boolean', default: false }
	}
});
if (!args.export || !args.repo) {
	console.error(
		'Usage: node scripts/letterboxd/dry-run.ts --export <zip> --repo <json> [--keys <file>]'
	);
	process.exit(1);
}

const root = new URL('../../', import.meta.url).pathname;
const { module: lb } = await runnerImport<Modules>(
	new URL('./modules.ts', import.meta.url).pathname,
	{
		configFile: false,
		logLevel: 'error',
		resolve: { alias: { $lib: `${root}src/lib` } }
	}
);

// TMDB, as the app calls it, with an optional on-disk cache between runs.
const env = Object.fromEntries(
	(existsSync(`${root}.env`) ? readFileSync(`${root}.env`, 'utf8') : '')
		.split('\n')
		.filter((line) => /^\s*[A-Z_]+=/.test(line))
		.map((line) => {
			const index = line.indexOf('=');
			return [
				line.slice(0, index).trim(),
				line
					.slice(index + 1)
					.trim()
					.replace(/^"|"$/g, '')
			];
		})
);
const token = process.env.TMDB_ACCESS_TOKEN ?? env.TMDB_ACCESS_TOKEN ?? env.TMDB_API_KEY;
if (!token) throw new Error('TMDB_ACCESS_TOKEN is not configured');
const cache: Record<string, unknown> =
	args.cache && existsSync(args.cache) ? JSON.parse(readFileSync(args.cache, 'utf8')) : {};

async function tmdb<T>(path: string, params: Record<string, string | number> = {}): Promise<T> {
	const url = new URL(`https://api.themoviedb.org/3/${path}`);
	url.searchParams.set('language', 'en-US');
	url.searchParams.set('region', 'US');
	for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
	const key = url.pathname + url.search;
	if (key in cache) return cache[key] as T;
	const headers: Record<string, string> = { Accept: 'application/json' };
	if (token!.includes('.')) headers.Authorization = `Bearer ${token}`;
	else url.searchParams.set('api_key', token!);
	for (let attempt = 0; ; attempt++) {
		const response = await fetch(url, { headers });
		if (response.status === 429 && attempt < 5) {
			await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
			continue;
		}
		if (!response.ok) throw new Error(`TMDB ${response.status} for ${path}`);
		const data = (await response.json()) as T;
		cache[key] = data;
		return data;
	}
}

type Result = {
	id: number;
	title?: string;
	name?: string;
	original_title?: string;
	original_name?: string;
	release_date?: string;
	first_air_date?: string;
	poster_path?: string | null;
};
const api: import('./modules.ts').TitleSearch = {
	async search(kind, query, year, anyRelease = false) {
		const path = kind === 'movie' ? 'movie' : 'tv';
		const filter =
			kind === 'tv_show' ? 'first_air_date_year' : anyRelease ? 'year' : 'primary_release_year';
		const data = await tmdb<{ results: Result[] }>(`search/${path}`, {
			query,
			include_adult: 'false',
			page: 1,
			...(year ? { [filter]: year } : {})
		});
		return data.results.flatMap((result) => {
			const title = result.title ?? result.name;
			if (!title) return [];
			const originalTitle = result.original_title ?? result.original_name;
			const date = result.release_date ?? result.first_air_date;
			return [
				{
					id: result.id,
					title,
					...(originalTitle ? { originalTitle } : {}),
					...(date ? { date } : {}),
					posterPath: result.poster_path ?? null
				}
			];
		});
	},
	async alternativeTitles(kind, id) {
		const data = await tmdb<{ titles?: { title?: string }[]; results?: { title?: string }[] }>(
			`${kind === 'movie' ? 'movie' : 'tv'}/${id}/alternative_titles`
		);
		return (data.titles ?? data.results ?? []).flatMap((entry) =>
			entry.title ? [entry.title] : []
		);
	}
};

const data = await lb.readLetterboxdExport(readFileSync(args.export));
const films = lb.exportFilms(data);
const matches: Record<string, import('./modules.ts').FilmMatch | null> = {};
let next = 0;
await Promise.all(
	Array.from({ length: 6 }, async () => {
		while (next < films.length) {
			const film = films[next++];
			const found = await lb.findTitle(api, film.name, film.year);
			matches[lb.filmKey(film)] = found && {
				tmdbId: found.tmdbId,
				title: found.title,
				...(found.year ? { year: found.year } : {}),
				...(found.creativeWorkType === 'tv_show' ? { creativeWorkType: 'tv_show' as const } : {}),
				...(found.exact ? {} : { doubtful: true as const }),
				...(found.seen?.length ? { seen: found.seen } : {})
			};
		}
	})
);
if (args.cache) writeFileSync(args.cache, JSON.stringify(cache));
if (args.matches) {
	writeFileSync(
		args.matches,
		JSON.stringify(films.map((film) => ({ ...film, match: matches[lb.filmKey(film)] })))
	);
}

type RepoRecord = { uri: string; cid: string; value: Record<string, unknown> };
const repo = JSON.parse(readFileSync(args.repo, 'utf8')) as Record<string, RepoRecord[]>;
const reviews = repo['social.popfeed.feed.review'] ?? [];
const lists = repo['social.popfeed.feed.list'] ?? [];
const items = repo['social.popfeed.feed.listItem'] ?? [];
const all = [...reviews, ...lists, ...items];
const did = (args.did ??
	all[0]?.uri.split('/')[2] ??
	'did:plc:unknown') as `did:${string}:${string}`;
const rkeyOf = (uri: string) => uri.slice(uri.lastIndexOf('/') + 1);

/** The record keys an import would have given these records. */
function derivedKeys() {
	const keys: string[] = [];
	const day = (value: unknown) => (typeof value === 'string' ? value.slice(0, 10) : '');
	const media = (value: Record<string, unknown>) => ({
		tmdbId: Number((value.identifiers as { tmdbId?: string } | undefined)?.tmdbId),
		...(value.creativeWorkType === 'tv_show' ? { creativeWorkType: 'tv_show' } : {})
	});
	for (const record of reviews) {
		const key = lb.importRkey({
			kind: 'review',
			...media(record.value),
			date: day(record.value.createdAt)
		});
		if (key === rkeyOf(record.uri)) keys.push(key);
	}
	const byUri = new Map(lists.map((list) => [list.uri, list]));
	for (const list of lists) {
		const value = list.value as { name?: string; listType?: string };
		const date = lb.tidDate(rkeyOf(list.uri));
		if (!date || !value.name) continue;
		const ref = {
			name: value.name,
			date,
			...(value.listType === 'favorites' ? { listType: 'favorites' as const } : {})
		};
		if (lb.importRkey({ kind: 'list', list: ref }) === rkeyOf(list.uri))
			keys.push(rkeyOf(list.uri));
	}
	for (const item of items) {
		const value = item.value;
		const rkey = rkeyOf(item.uri);
		for (const kind of ['watched', 'watchlist', 'liked'] as const) {
			for (const date of [day(value.completedAt), day(value.addedAt)]) {
				if (date && lb.importRkey({ kind, ...media(value), date }) === rkey) keys.push(rkey);
			}
		}
		const list = byUri.get(value.listUri as string);
		const listValue = list?.value as { name?: string; listType?: string } | undefined;
		if (list && listValue?.name) {
			const ref = {
				name: listValue.name,
				date: lb.tidDate(rkeyOf(list.uri)) ?? '',
				uri: list.uri,
				...(listValue.listType === 'favorites' ? { listType: 'favorites' as const } : {})
			};
			if (lb.importRkey({ kind: 'listItem', list: ref, ...media(value) }) === rkey) keys.push(rkey);
		}
	}
	return [...new Set(keys)];
}

const keys = args.keys
	? readFileSync(args.keys, 'utf8').trim().startsWith('[')
		? (JSON.parse(readFileSync(args.keys, 'utf8')) as string[])
		: readFileSync(args.keys, 'utf8').split(/\s+/).filter(Boolean)
	: derivedKeys();

const own = lb.ownLists(lists, did);
const existing = lb.existingStateFrom(did, { reviews, lists, items }, own, keys);
const plan = lb.planImport(data, matches, existing);

// What the import would write, by collection.
const ops = {
	review: { create: 0, update: 0, delete: 0 },
	listItem: { create: 0, update: 0, delete: 0 },
	list: { create: 0, update: 0, delete: 0 }
};
const corrected: string[] = [];
const ratings: string[] = [];
const added: string[] = [];
const byRkey = new Map(all.map((record) => [rkeyOf(record.uri), record]));
for (const item of plan.items) {
	if (item.kind === 'rating') {
		ops.review.update++;
		ratings.push(`${item.title} (${item.date}): ${item.from} → ${item.rating}`);
		continue;
	}
	if (item.kind === 'list') {
		if (item.list.uri) ops.list.update++;
		else ops.list.create++;
		continue;
	}
	ops[item.kind === 'review' ? 'review' : 'listItem'].create++;
	const where = item.kind === 'listItem' ? `list "${item.list.name}"` : item.kind;
	const type = item.creativeWorkType === 'tv_show' ? ' [show]' : '';
	if (item.kind === 'review' && item.replaces?.collection === 'listItem') {
		// An unrated diary row (a watched item) that has a current rating now.
		ops.listItem.delete++;
		ratings.push(`${item.title} (${item.date}): watched → ${item.rating}`);
	} else if ('replaces' in item && item.replaces) {
		ops[item.replaces.collection].delete++;
		const old = byRkey.get(item.replaces.rkey)?.value.title;
		const oldValue = byRkey.get(item.replaces.rkey)?.value as Record<string, unknown> | undefined;
		corrected.push(
			`${where}: ${String(old)} (${item.replaces.tmdbId}, ${String(oldValue?.createdAt ?? oldValue?.addedAt).slice(0, 10)}) → ${item.title}${type} (${item.tmdbId}, ${item.date})`
		);
	} else {
		added.push(`${where}: ${item.title}${type} (${item.date})`);
	}
}

console.log(
	`films ${films.length}, matched ${Object.values(matches).filter(Boolean).length}, guesses ${Object.values(matches).filter((match) => match?.doubtful).length}, shows ${Object.values(matches).filter((match) => match?.creativeWorkType === 'tv_show').length}`
);
console.log(
	`import keys: ${keys.length} (${args.keys ? 'from --keys' : 'recomputed from records'})`
);
console.log('plan counts', JSON.stringify(plan.counts));
console.log(
	'lists',
	JSON.stringify(plan.lists.map((list) => ({ added: list.added, existing: list.existing })))
);
console.log('favourites', JSON.stringify(plan.favorites));
console.log('unmatched', plan.unmatched.length);
for (const [collection, counts] of Object.entries(ops)) {
	console.log(
		`${collection}: create ${counts.create}, update ${counts.update}, delete ${counts.delete}`
	);
}
if (args.details) {
	console.log('\ncorrected:');
	for (const line of corrected) console.log(`  ${line}`);
	console.log('\nratings:');
	for (const line of ratings) console.log(`  ${line}`);
	console.log('\nnew:');
	for (const line of added) console.log(`  ${line}`);
	console.log('\nstill unmatched:');
	for (const film of plan.unmatched) console.log(`  ${film.name} (${film.year ?? '?'})`);
	console.log('\nguesses:');
	for (const film of films) {
		const match = matches[lb.filmKey(film)];
		if (match?.doubtful)
			console.log(`  ${film.name} (${film.year}) → ${match.title} (${match.year ?? '?'})`);
	}
}
