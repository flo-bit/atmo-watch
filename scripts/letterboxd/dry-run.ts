#!/usr/bin/env node
/**
 * What re-running the Letterboxd import would do to an account, without
 * writing anything: runs the app's parser, matcher (against TMDB) and planner
 * on an export zip and a dump of the account's records.
 *
 *   node scripts/letterboxd/dry-run.ts --export export.zip --repo repo.json
 *     [--cache /tmp/tmdb-cache.json] [--matches /tmp/matches.json] [--did did:plc:…] [--details]
 *
 * repo.json: `{ "<collection>": [{ "uri", "cid", "value" }] }` for the
 * review, list and listItem collections. Needs TMDB_ACCESS_TOKEN or TMDB_API_KEY in .env.
 * `--details` lists titles to add, never review text.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { runnerImport } from 'vite';

type Modules = typeof import('./modules.ts');

const { values: args } = parseArgs({
	options: {
		export: { type: 'string' },
		repo: { type: 'string' },
		cache: { type: 'string' },
		did: { type: 'string' },
		matches: { type: 'string' },
		details: { type: 'boolean', default: false }
	}
});
if (!args.export || !args.repo) {
	console.error('Usage: node scripts/letterboxd/dry-run.ts --export <zip> --repo <json>');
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
				...(found.exact ? {} : { doubtful: true as const })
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
const existing = lb.existingStateFrom({ reviews, lists, items }, lb.ownLists(lists, did));
const plan = lb.planImport(data, matches, existing);
console.log({
	counts: plan.counts,
	favorites: plan.favorites,
	lists: plan.lists.map(({ name, added }) => ({ name, added })),
	unmatched: plan.unmatched.length
});
if (args.details)
	for (const item of plan.items)
		console.log(`${item.kind}: ${item.kind === 'list' ? item.list.name : item.title}`);
