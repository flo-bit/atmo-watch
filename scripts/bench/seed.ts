#!/usr/bin/env node
/**
 * Fills the LOCAL Wrangler D1 with synthetic popfeed records for the query
 * benchmark (`bench.ts`). Never runs against the remote database.
 *
 *   node scripts/bench/seed.ts            # add the benchmark data
 *   node scripts/bench/seed.ts --clear    # remove it again
 *
 * All synthetic accounts use `did:plc:bench…` DIDs, so `--clear` removes only
 * them. Shapes follow `src/lib/server/log-records.ts`.
 */
import { parseArgs } from 'node:util';
import { openLocal } from './local-db.ts';
import {
	BENCH_PREFIX,
	FOLLOW_COUNT,
	HEAVY_COUNT as HEAVY,
	LIGHT_COUNT as LIGHT,
	VIEWER,
	heavyDid,
	lightDid
} from './accounts.ts';

const { values: args } = parseArgs({ options: { clear: { type: 'boolean', default: false } } });
const NOW = Date.UTC(2026, 11, 8, 12);
const DAY = 86_400_000;
const FILM_POOL = 12_000;

// Deterministic PRNG so every run builds the same data.
let seed = 42;
function random() {
	seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
	return seed / 2 ** 32;
}
const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
/** Popular films come up more often (roughly Zipf). */
const film = () => 1 + Math.floor(FILM_POOL * random() ** 2.2);
const iso = (ms: number) => new Date(ms).toISOString();
const noon = (ms: number) => new Date(Math.floor(ms / DAY) * DAY + DAY / 2).toISOString();

const S32 = '234567abcdefghijklmnopqrstuvwxyz';
let tidClock = 0;
/** A TID from a timestamp; increasing within one run so rkeys stay unique. */
function tid(ms: number) {
	let micros = Math.max(ms * 1000, tidClock + 1);
	tidClock = micros;
	let out = '';
	for (let i = 0; i < 11; i++) {
		out = S32[micros % 32] + out;
		micros = Math.floor(micros / 32);
	}
	return out + S32[int(0, 31)] + S32[int(0, 31)];
}

type Row = { uri: string; did: string; rkey: string; record: string; time_us: number };
const rows: Record<string, Row[]> = { review: [], list: [], listItem: [], like: [], profile: [] };
const NSID: Record<string, string> = {
	review: 'social.popfeed.feed.review',
	list: 'social.popfeed.feed.list',
	listItem: 'social.popfeed.feed.listItem',
	like: 'social.popfeed.feed.like',
	profile: 'app.bsky.actor.profile'
};

function add(collection: string, did: string, value: Record<string, unknown>, ms: number) {
	const rkey = collection === 'profile' ? 'self' : tid(ms);
	const uri = `at://${did}/${NSID[collection]}/${rkey}`;
	rows[collection].push({
		uri,
		did,
		rkey,
		record: JSON.stringify({ $type: NSID[collection], ...value }),
		time_us: Math.min(ms, NOW) * 1000
	});
	return uri;
}

function media(tmdbId: number) {
	const year = 1950 + (tmdbId % 76);
	return {
		identifiers: { tmdbId: String(tmdbId), imdbId: `tt${String(tmdbId).padStart(7, '0')}` },
		creativeWorkType: tmdbId % 9 === 0 ? 'tv_show' : 'movie',
		title: `Film ${tmdbId}`,
		posterUrl: `https://image.tmdb.org/t/p/w500/poster${tmdbId}.jpg`,
		backdropUrl: `https://image.tmdb.org/t/p/original/backdrop${tmdbId}.jpg`,
		releaseDate: `${year}-06-01T00:00:00.000Z`,
		genres: ['Drama', 'Comedy'].slice(0, 1 + (tmdbId % 2)),
		mainCredit: `Director ${tmdbId % 500}`,
		mainCreditRole: 'director'
	};
}

function review(did: string, tmdbId: number, watchedMs: number, revisit: boolean) {
	const written = random() < 0.25;
	// Some written reviews have no rating (rating 0).
	const rating = written && random() < 0.1 ? 0 : int(1, 10);
	return add(
		'review',
		did,
		{
			...media(tmdbId),
			rating,
			createdAt: noon(watchedMs),
			text: written ? `Thoughts on film ${tmdbId}. `.repeat(int(1, 12)).trim() : '',
			containsSpoilers: false,
			facets: [],
			isRevisit: revisit,
			tags: []
		},
		watchedMs
	);
}

function list(did: string, name: string, listType: string | undefined, ms: number, extra = {}) {
	return add(
		'list',
		did,
		{
			name,
			...(listType ? { listType } : {}),
			ordered: false,
			tags: [],
			createdAt: iso(ms),
			...extra
		},
		ms
	);
}

function listItem(
	did: string,
	listUri: string,
	listType: string | undefined,
	tmdbId: number,
	addedMs: number,
	completedMs?: number
) {
	return add(
		'listItem',
		did,
		{
			...media(tmdbId),
			listUri,
			...(listType ? { listType } : {}),
			addedAt: iso(addedMs),
			...(completedMs !== undefined
				? {
						completedAt: completedMs === addedMs ? iso(addedMs) : noon(completedMs),
						status: '#finished'
					}
				: {})
		},
		addedMs
	);
}

function profile(did: string, name: string) {
	add(
		'profile',
		did,
		{ displayName: name, description: '', createdAt: iso(NOW - 400 * DAY) },
		NOW - 400 * DAY
	);
}

/** A Letterboxd import: years of diary entries, a watched list, a watchlist, likes, lists. */
function heavyUser(did: string, index: number) {
	profile(did, `Heavy ${index}`);
	const start = NOW - 15 * 365 * DAY;
	const reviewed: number[] = [];
	for (let i = 0; i < 5_000; i++) {
		const watched = start + Math.floor(((i + random()) / 5_000) * (NOW - start - DAY));
		const tmdbId =
			reviewed.length > 200 && random() < 0.15 ? reviewed[int(0, reviewed.length - 1)] : film();
		review(did, tmdbId, watched, reviewed.includes(tmdbId));
		reviewed.push(tmdbId);
	}

	const importedAt = NOW - 20 * DAY;
	const watchedList = list(did, 'Watched Movies', 'watched', importedAt);
	for (let i = 0; i < 3_000; i++) {
		const tmdbId = i < 600 ? reviewed[int(0, reviewed.length - 1)] : film();
		const added = importedAt + i * 1000;
		// Imported watches carry their own date; app-added "watched" markers don't.
		const plainMarker = i < 600;
		listItem(
			did,
			watchedList,
			'watched',
			tmdbId,
			added,
			plainMarker ? added : start + int(0, 5000) * DAY
		);
	}
	const watchlist = list(did, 'Watchlist', 'movie_watchlist', importedAt);
	for (let i = 0; i < 500; i++)
		listItem(did, watchlist, 'movie_watchlist', film(), importedAt + i * 1000);
	const liked = list(did, 'Liked', 'liked', importedAt);
	for (let i = 0; i < 300; i++)
		listItem(did, liked, 'liked', reviewed[int(0, reviewed.length - 1)], importedAt + i * 1000);
	const favoriteItems: string[] = [];
	const favorites = list(did, 'Favorites', 'favorites', importedAt);
	for (let i = 0; i < 4; i++) {
		favoriteItems.push(
			listItem(did, favorites, 'favorites', reviewed[i * 7], importedAt + i * 1000)
		);
	}
	// itemOrder lives on the list record; rewrite it with the item URIs.
	const favoritesRow = rows.list.find((row) => row.uri === favorites)!;
	favoritesRow.record = JSON.stringify({
		...JSON.parse(favoritesRow.record),
		ordered: true,
		itemOrder: favoriteItems
	});
	for (let l = 0; l < 16; l++) {
		const custom = list(did, `List ${l}`, undefined, importedAt - l * DAY);
		for (let i = 0; i < 25; i++)
			listItem(did, custom, undefined, film(), importedAt - l * DAY + i * 1000);
	}
}

function lightUser(did: string, index: number) {
	profile(did, `Light ${index}`);
	const reviews = int(0, 25);
	const reviewed: number[] = [];
	for (let i = 0; i < reviews; i++) {
		// Mostly recent, so top rated and friends' activity have something.
		const watched = NOW - Math.floor(random() ** 2 * 365 * DAY);
		const tmdbId = film();
		reviewed.push(tmdbId);
		review(did, tmdbId, watched, false);
	}
	if (random() < 0.6) {
		const listCreated = NOW - int(30, 300) * DAY;
		const watched = list(did, 'Watched Movies', 'watched_movies', listCreated);
		for (let i = 0; i < int(1, 12); i++) {
			const added = NOW - int(0, 200) * DAY;
			listItem(did, watched, 'watched_movies', film(), added, added);
		}
		const watchlist = list(did, 'Watchlist', 'movie_watchlist', listCreated);
		for (let i = 0; i < int(0, 15); i++)
			listItem(did, watchlist, 'movie_watchlist', film(), NOW - int(0, 200) * DAY);
	}
	return reviewed;
}

async function main() {
	const { db, dispose } = await openLocal();
	try {
		const tables = ['review', 'list', 'listItem', 'like', 'profile', 'popfeedProfile', 'comment'];
		for (const table of tables) {
			await db.prepare(`DELETE FROM records_${table} WHERE did LIKE '${BENCH_PREFIX}%'`).run();
		}
		await db.prepare(`DELETE FROM identities WHERE did LIKE '${BENCH_PREFIX}%'`).run();
		await db.prepare(`DELETE FROM backfills WHERE did LIKE '${BENCH_PREFIX}%'`).run();
		await db
			.prepare(`DELETE FROM _contrail_meta WHERE key LIKE 'profile-miss:at://${BENCH_PREFIX}%'`)
			.run();
		if (args.clear) {
			console.log('Removed benchmark data.');
			return;
		}

		for (let i = 0; i < HEAVY; i++) heavyUser(heavyDid(i), i);
		for (let i = 0; i < LIGHT; i++) lightUser(lightDid(i), i);
		profile(VIEWER, 'Viewer');
		// Likes on written reviews from light users.
		const written = rows.review.filter((row) => row.record.includes('"text":"Thoughts'));
		for (let i = 0; i < 3_000; i++) {
			const target = written[int(0, written.length - 1)];
			add(
				'like',
				lightDid(int(0, LIGHT - 1)),
				{ subjectUri: target.uri, subjectType: 'review', createdAt: iso(NOW - int(0, 300) * DAY) },
				NOW - int(0, 300) * DAY
			);
		}

		const dids = [
			VIEWER,
			...Array.from({ length: HEAVY }, (_, i) => heavyDid(i)),
			...Array.from({ length: LIGHT }, (_, i) => lightDid(i))
		];
		const indexedAt = Date.now() * 1000;
		for (const [collection, list] of Object.entries(rows)) {
			for (let offset = 0; offset < list.length; offset += 2_000) {
				const chunk = list.slice(offset, offset + 2_000);
				await db
					.prepare(
						`INSERT OR REPLACE INTO records_${collection} (uri, did, rkey, cid, record, time_us, indexed_at)
						 SELECT json_extract(value, '$.uri'), json_extract(value, '$.did'), json_extract(value, '$.rkey'),
						        'bafyreibench', json_extract(value, '$.record'), json_extract(value, '$.time_us'), ?
						   FROM json_each(?)`
					)
					.bind(indexedAt, JSON.stringify(chunk))
					.run();
			}
			console.log(`${collection}: ${list.length}`);
		}

		// Known identities, finished backfills and cached profile misses: reads
		// never try the network for synthetic accounts.
		const allCollections = [
			...Object.values(NSID),
			'social.popfeed.feed.comment',
			'social.popfeed.actor.profile',
			'watch.atmo.alpha.video'
		];
		for (let offset = 0; offset < dids.length; offset += 500) {
			const chunk = JSON.stringify(dids.slice(offset, offset + 500));
			await db
				.prepare(
					`INSERT OR REPLACE INTO identities (did, handle, pds, resolved_at)
					 SELECT value, replace(substr(value, 9), ':', '-') || '.bench.test', 'https://pds.bench.test', ?
					   FROM json_each(?)`
				)
				.bind(Date.now() + 365 * DAY, chunk)
				.run();
			await db
				.prepare(
					`INSERT OR REPLACE INTO backfills (did, collection, completed)
					 SELECT d.value, c.value, 1 FROM json_each(?) d, json_each(?) c`
				)
				.bind(chunk, JSON.stringify(allCollections))
				.run();
			await db
				.prepare(
					`INSERT OR REPLACE INTO _contrail_meta (key, value)
					 SELECT 'profile-miss:at://' || value || '/social.popfeed.actor.profile/self', ? FROM json_each(?)`
				)
				.bind(String(Date.now() + 365 * DAY), chunk)
				.run();
		}

		// Relation counts Contrail keeps on the parent rows.
		await db
			.prepare(
				`UPDATE records_list SET count_listItem = (
			   SELECT COUNT(*) FROM records_listItem i WHERE json_extract(i.record, '$.listUri') = records_list.uri)
			 WHERE did LIKE '${BENCH_PREFIX}%'`
			)
			.run();
		await db
			.prepare(
				`UPDATE records_review SET count_like = (
			   SELECT COUNT(DISTINCT l.did) FROM records_like l WHERE json_extract(l.record, '$.subjectUri') = records_review.uri)
			 WHERE did LIKE '${BENCH_PREFIX}%'`
			)
			.run();
		await db.prepare('PRAGMA optimize').run();
		console.log(
			`Seeded ${HEAVY} heavy, ${LIGHT} light accounts; the viewer follows ${FOLLOW_COUNT}.`
		);
	} finally {
		await dispose();
	}
}

await main();
