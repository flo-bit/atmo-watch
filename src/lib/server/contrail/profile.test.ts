import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recordsTableName, type Database } from '@atmo-dev/contrail';
import {
	profileFilmsResponse,
	profileLikedResponse,
	profileStatsResponse,
	profileWatchlistResponse
} from './profile';

const ALICE = 'did:plc:alice';
const BOB = 'did:plc:bob';
let sqlite: DatabaseSync;
let db: Database;
let sqls: string[];
let counter = 0;

beforeEach(() => {
	sqlite = new DatabaseSync(':memory:');
	sqls = [];
	const statement = (sql: string, bindings: unknown[]) => ({
		all: async () => {
			sqls.push(sql);
			return { results: sqlite.prepare(sql).all(...(bindings as string[])) };
		},
		first: async () => {
			sqls.push(sql);
			return sqlite.prepare(sql).get(...(bindings as string[]));
		}
	});
	db = {
		prepare: (sql: string) => ({ bind: (...bindings: unknown[]) => statement(sql, bindings) })
	} as unknown as Database;
	for (const collection of ['review', 'list', 'listItem']) {
		sqlite.exec(`CREATE TABLE ${recordsTableName(collection)} (
			uri TEXT PRIMARY KEY, did TEXT NOT NULL, rkey TEXT, cid TEXT, record TEXT,
			time_us INTEGER, indexed_at INTEGER)`);
		sqlite.exec(`CREATE INDEX idx_${collection}_did ON ${recordsTableName(collection)}(did)`);
	}
	sqlite.exec(`CREATE TABLE moderation_hidden (
		subject TEXT NOT NULL, kind TEXT NOT NULL, cid TEXT NOT NULL DEFAULT '',
		starts_at INTEGER, exp INTEGER)`);
});

afterEach(() => sqlite.close());

function insert(collection: string, did: string, value: Record<string, unknown>) {
	const rkey = `r${++counter}`;
	const uri = `at://${did}/${collection}/${rkey}`;
	sqlite
		.prepare(
			`INSERT INTO ${recordsTableName(collection)} (uri, did, rkey, cid, record, time_us, indexed_at)
			 VALUES (?, ?, ?, 'cid', ?, 0, 0)`
		)
		.run(uri, did, rkey, JSON.stringify(value));
	return uri;
}

function review(did: string, tmdbId: string, createdAt: string, rating: number, extra = {}) {
	return insert('review', did, {
		creativeWorkType: 'movie',
		identifiers: { tmdbId },
		title: `Film ${tmdbId}`,
		posterUrl: `https://image.tmdb.org/t/p/w500/${tmdbId}.jpg`,
		releaseDate: `20${tmdbId.padStart(2, '0')}-01-01T00:00:00.000Z`,
		createdAt,
		rating,
		...extra
	});
}

function listItem(did: string, listUri: string, tmdbId: string, extra = {}) {
	return insert('listItem', did, {
		listUri,
		creativeWorkType: 'movie',
		identifiers: { tmdbId },
		title: `Film ${tmdbId}`,
		addedAt: '2026-03-01T12:00:00.000Z',
		...extra
	});
}

async function call(
	handler: (db: Database, params: URLSearchParams) => Promise<Response>,
	params: Record<string, string>
) {
	const response = await handler(db, new URLSearchParams(params));
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return { status: response.status, body: (await response.json()) as any };
}

describe('profile films', () => {
	beforeEach(() => {
		// A rewatch: the later review's rating wins.
		review(ALICE, '10', '2025-01-01T12:00:00.000Z', 6);
		review(ALICE, '10', '2026-05-01T12:00:00.000Z', 9, { isRevisit: true });
		// Latest review is a written one without a rating: keep the previous rating.
		review(ALICE, '11', '2025-06-01T12:00:00.000Z', 4);
		review(ALICE, '11', '2026-06-01T12:00:00.000Z', 0, { text: 'Still thinking' });
		const watched = insert('list', ALICE, { name: 'Watched Movies', listType: 'watched' });
		listItem(ALICE, watched, '12', { completedAt: '2026-02-01T12:00:00.000Z' });
		listItem(ALICE, watched, '10', { completedAt: '2024-02-01T12:00:00.000Z' });
		const other = insert('list', ALICE, { name: 'Favorites', listType: 'favorites' });
		listItem(ALICE, other, '13');
		review(BOB, '14', '2026-01-01T12:00:00.000Z', 8);
		review(ALICE, 'abc', '2026-01-01T12:00:00.000Z', 8);
	});

	it('shows each film once with its latest rating', async () => {
		const { body } = await call(profileFilmsResponse, { actor: ALICE });
		expect(body.items.map((item: { tmdbId: number }) => item.tmdbId)).toEqual([11, 10, 12]);
		expect(body.items[0]).toMatchObject({ rating: 4, watchedAt: '2026-06-01T12:00:00.000Z' });
		expect(body.items[1]).toMatchObject({ rating: 9, title: 'Film 10' });
		expect(body.items[2].rating).toBeUndefined();
		expect(body.cursor).toBeUndefined();
	});

	it('ignores plain watched markers of reviewed titles, like the diary', async () => {
		const watched = insert('list', BOB, { name: 'Watched Movies', listType: 'watched' });
		review(BOB, '21', '2025-11-03T12:00:00.000Z', 7);
		listItem(BOB, watched, '21', {
			addedAt: '2026-12-07T20:00:00.000Z',
			completedAt: '2026-12-07T20:00:00.000Z'
		});
		const films = await call(profileFilmsResponse, { actor: BOB });
		expect(films.body.items.find((item: { tmdbId: number }) => item.tmdbId === 21)).toMatchObject({
			watchedAt: '2025-11-03T12:00:00.000Z',
			rating: 7
		});
		const stats = await call(profileStatsResponse, { actor: BOB, year: '2026' });
		expect(stats.body).toEqual({ watched: 2, watchedThisYear: 1 });
	});

	it('breaks same-day ties like rating summaries: the later record wins', async () => {
		for (const [rkey, rating] of [
			['3aaa', 5],
			['3bbb', 7]
		] as const) {
			sqlite
				.prepare(
					`INSERT INTO ${recordsTableName('review')} (uri, did, rkey, cid, record, time_us, indexed_at)
					 VALUES (?, ?, ?, 'cid', ?, 0, 0)`
				)
				.run(
					`at://${BOB}/review/${rkey}`,
					BOB,
					rkey,
					JSON.stringify({
						creativeWorkType: 'movie',
						identifiers: { tmdbId: '20' },
						title: 'Film 20',
						createdAt: '2026-04-01T12:00:00.000Z',
						rating
					})
				);
		}
		const { body } = await call(profileFilmsResponse, { actor: BOB });
		expect(body.items.find((item: { tmdbId: number }) => item.tmdbId === 20).rating).toBe(7);
	});

	it('sorts by rating and release year, and pages', async () => {
		const byRating = await call(profileFilmsResponse, { actor: ALICE, sort: 'rating' });
		expect(byRating.body.items.map((item: { tmdbId: number }) => item.tmdbId)).toEqual([
			10, 11, 12
		]);
		const byYear = await call(profileFilmsResponse, { actor: ALICE, sort: 'year', limit: '2' });
		expect(byYear.body.items.map((item: { tmdbId: number }) => item.tmdbId)).toEqual([11, 10]);
		expect(byYear.body.cursor).toBe('2');
		const next = await call(profileFilmsResponse, {
			actor: ALICE,
			sort: 'year',
			limit: '2',
			cursor: '2'
		});
		expect(next.body.items.map((item: { tmdbId: number }) => item.tmdbId)).toEqual([12]);
		expect(next.body.cursor).toBeUndefined();
	});

	it('counts distinct films in total and this year', async () => {
		const { body } = await call(profileStatsResponse, { actor: ALICE, year: '2026' });
		expect(body).toEqual({ watched: 3, watchedThisYear: 3 });
		const last = await call(profileStatsResponse, { actor: ALICE, year: '2025' });
		expect(last.body).toEqual({ watched: 3, watchedThisYear: 2 });
	});

	it('rejects bad parameters', async () => {
		expect((await call(profileFilmsResponse, { actor: 'alice.test' })).status).toBe(400);
		expect((await call(profileFilmsResponse, { actor: ALICE, sort: 'title' })).status).toBe(400);
		expect((await call(profileFilmsResponse, { actor: ALICE, limit: '500' })).status).toBe(400);
		expect((await call(profileFilmsResponse, { actor: ALICE, cursor: '-1' })).status).toBe(400);
	});

	it('filters by the did index', async () => {
		await call(profileFilmsResponse, { actor: ALICE });
		const plan = sqlite
			.prepare(`EXPLAIN QUERY PLAN ${sqls[0]}`)
			.all(
				...[
					ALICE,
					'watched',
					'watched_movies',
					'watched_tv_shows',
					'Watched Movies',
					'Watched Shows',
					ALICE,
					ALICE,
					60,
					0
				]
			)
			.map((row) => String((row as { detail: string }).detail));
		expect(plan.some((line) => line.includes('idx_review_did'))).toBe(true);
		expect(plan.some((line) => line.includes('idx_listItem_did'))).toBe(true);
		expect(plan.some((line) => /SCAN records_(review|listItem)\b(?! USING)/.test(line))).toBe(
			false
		);
	});
});

describe('profile watchlist', () => {
	it('returns watchlist titles once, newest first', async () => {
		const watchlist = insert('list', ALICE, { name: 'Watchlist', listType: 'movie_watchlist' });
		listItem(ALICE, watchlist, '20', { addedAt: '2026-01-01T12:00:00.000Z' });
		listItem(ALICE, watchlist, '21', { addedAt: '2026-02-01T12:00:00.000Z' });
		listItem(ALICE, watchlist, '20', { addedAt: '2026-03-01T12:00:00.000Z' });
		const other = insert('list', ALICE, { name: 'Watchlist ideas', listType: 'favorites' });
		listItem(ALICE, other, '22');

		const { body } = await call(profileWatchlistResponse, { actor: ALICE, limit: '1' });
		expect(body.items.map((item: { tmdbId: number }) => item.tmdbId)).toEqual([20]);
		expect(body.cursor).toBe('1');
		const next = await call(profileWatchlistResponse, { actor: ALICE, cursor: '1' });
		expect(next.body.items.map((item: { tmdbId: number }) => item.tmdbId)).toEqual([21]);
	});
});

describe('profile liked', () => {
	it('pages through liked films, newest first, without other lists', async () => {
		const liked = insert('list', ALICE, { name: 'Liked', listType: 'liked' });
		const watchlist = insert('list', ALICE, { name: 'Watchlist', listType: 'movie_watchlist' });
		const day = (index: number) =>
			new Date(Date.UTC(2025, 0, 1) + index * 86_400_000).toISOString();
		for (let index = 1; index <= 130; index++) {
			listItem(ALICE, liked, String(index), { addedAt: day(index) });
		}
		listItem(ALICE, liked, '5', { addedAt: day(200) }); // a duplicate counts once, at its newest
		listItem(ALICE, watchlist, '999', { addedAt: day(300) });
		listItem(BOB, liked, '998', { addedAt: day(300) });

		const seen: number[] = [];
		let cursor: string | undefined;
		let pages = 0;
		do {
			const { body } = await call(profileLikedResponse, {
				actor: ALICE,
				limit: '60',
				...(cursor ? { cursor } : {})
			});
			seen.push(...body.items.map((item: { tmdbId: number }) => item.tmdbId));
			cursor = body.cursor;
			pages++;
		} while (cursor);

		expect(pages).toBe(3);
		expect(seen).toHaveLength(130);
		expect(seen.slice(0, 3)).toEqual([5, 130, 129]);
		expect(seen.at(-1)).toBe(1);
		expect(seen).not.toContain(999);
		expect(sqls.at(-1)).toMatch(/LIMIT \? OFFSET \?/);
	});
});

describe('profile films against a plain model', () => {
	type Log = {
		uri: string;
		type: string;
		tmdbId: number;
		watchedAt: string;
		timeUs: number;
		rating?: number;
		releaseDate?: string;
	};

	it('matches for random histories, every sort and page', async () => {
		let seed = 11;
		const random = () => (seed = (seed * 1_664_525 + 1_013_904_223) % 2 ** 32) / 2 ** 32;
		const pick = <T>(values: T[]) => values[Math.floor(random() * values.length)];
		const day = (offset: number) => new Date(Date.UTC(2024, 0, 1) + offset * 86_400_000);
		const logs: Log[] = [];
		const reviewed = new Set<string>();
		const plainMarkers: Array<Log & { key: string }> = [];
		const watched = insert('list', ALICE, { name: 'Watched Movies', listType: 'watched' });
		const watchlist = insert('list', ALICE, { name: 'Watchlist', listType: 'movie_watchlist' });
		let time = 0;
		const add = (collection: string, value: Record<string, unknown>) => {
			const rkey = `t${String(++counter).padStart(6, '0')}`;
			const uri = `at://${ALICE}/${collection}/${rkey}`;
			// Same-time ties are common in imports.
			time += random() < 0.3 ? 0 : 1;
			sqlite
				.prepare(
					`INSERT INTO ${recordsTableName(collection)} (uri, did, rkey, cid, record, time_us, indexed_at)
					 VALUES (?, ?, ?, 'cid', ?, ?, 0)`
				)
				.run(uri, ALICE, rkey, JSON.stringify(value), time);
			return { uri, timeUs: time };
		};
		for (let i = 0; i < 300; i++) {
			const tmdbId = 1 + Math.floor(random() * 40);
			const type = tmdbId % 5 === 0 ? 'tv_show' : 'movie';
			const key = `${type}:${tmdbId}`;
			// Several logs on the same day, some at the same moment.
			const when = day(Math.floor(random() * 60))
				.toISOString()
				.replace('T00', `T${pick(['00', '12'])}`);
			const releaseDate =
				random() < 0.2 ? undefined : `${1990 + (tmdbId % 30)}-01-01T00:00:00.000Z`;
			const media = {
				creativeWorkType: type,
				identifiers: { tmdbId: String(tmdbId) },
				title: `Film ${tmdbId}`,
				...(releaseDate ? { releaseDate } : {})
			};
			const kind = random();
			if (kind < 0.55) {
				const rating = pick([0, 0, 1, 4, 7, 10]);
				const { uri, timeUs } = add('review', { ...media, createdAt: when, rating });
				reviewed.add(key);
				logs.push({
					uri,
					type,
					tmdbId,
					watchedAt: when,
					timeUs,
					...(rating > 0 ? { rating } : {}),
					releaseDate
				});
			} else if (kind < 0.85) {
				const plain = random() < 0.4;
				const addedAt = plain ? when : day(70).toISOString();
				const { uri, timeUs } = add('listItem', {
					...media,
					listUri: watched,
					addedAt,
					...(plain && random() < 0.5 ? {} : { completedAt: when })
				});
				const log = { uri, type, tmdbId, watchedAt: when, timeUs, releaseDate };
				if (plain) plainMarkers.push({ ...log, key });
				else logs.push(log);
			} else {
				add('listItem', { ...media, listUri: watchlist, addedAt: when });
			}
		}
		// Plain markers count only for titles without a review.
		logs.push(...plainMarkers.filter((marker) => !reviewed.has(marker.key)));

		const newestFirst = (a: Log, b: Log) =>
			Date.parse(b.watchedAt) - Date.parse(a.watchedAt) ||
			b.timeUs - a.timeUs ||
			(b.uri < a.uri ? -1 : b.uri > a.uri ? 1 : 0);
		const byFilm = new Map<string, Log[]>();
		for (const log of logs) {
			const key = `${log.type}:${log.tmdbId}`;
			byFilm.set(key, [...(byFilm.get(key) ?? []), log]);
		}
		const films = [...byFilm.values()].map((film) => {
			const sorted = [...film].sort(newestFirst);
			const releases = film.flatMap((log) => (log.releaseDate ? [log.releaseDate] : []));
			return {
				type: sorted[0].type,
				tmdbId: sorted[0].tmdbId,
				watchedAt: sorted[0].watchedAt,
				rating: sorted.find((log) => log.rating !== undefined)?.rating,
				releaseDate: releases.sort().at(-1)
			};
		});
		type Film = (typeof films)[number];
		const tail = (a: Film, b: Film) =>
			b.watchedAt.localeCompare(a.watchedAt) || a.type.localeCompare(b.type) || a.tmdbId - b.tmdbId;
		const orders: Record<string, (a: Film, b: Film) => number> = {
			date: tail,
			rating: (a, b) =>
				Number(a.rating === undefined) - Number(b.rating === undefined) ||
				(b.rating ?? 0) - (a.rating ?? 0) ||
				tail(a, b),
			year: (a, b) =>
				Number(a.releaseDate === undefined) - Number(b.releaseDate === undefined) ||
				(b.releaseDate ?? '').localeCompare(a.releaseDate ?? '') ||
				tail(a, b)
		};

		for (const [sort, order] of Object.entries(orders)) {
			const expected = [...films].sort(order).map((film) => ({
				tmdbId: film.tmdbId,
				watchedAt: film.watchedAt,
				...(film.rating !== undefined ? { rating: film.rating } : {}),
				...(film.releaseDate ? { releaseDate: film.releaseDate } : {})
			}));
			const actual = [];
			for (let cursor = 0; cursor < films.length; cursor += 7) {
				const { body } = await call(profileFilmsResponse, {
					actor: ALICE,
					sort,
					limit: '7',
					cursor: String(cursor)
				});
				actual.push(
					...body.items.map((item: Record<string, unknown>) => ({
						tmdbId: item.tmdbId,
						watchedAt: item.watchedAt,
						...(item.rating !== undefined ? { rating: item.rating } : {}),
						...(item.releaseDate ? { releaseDate: item.releaseDate } : {})
					}))
				);
			}
			expect(actual, sort).toEqual(expected);
		}

		const { body: stats } = await call(profileStatsResponse, { actor: ALICE, year: '2024' });
		expect(stats).toEqual({
			watched: films.length,
			watchedThisYear: new Set(
				logs.filter((log) => log.watchedAt.startsWith('2024')).map((l) => `${l.type}:${l.tmdbId}`)
			).size
		});
	});
});
