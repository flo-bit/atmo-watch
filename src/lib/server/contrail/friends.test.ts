import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recordsTableName, type Database } from '@atmo-dev/contrail';
import {
	mediaFriendsResponse,
	queryActivity,
	queryMediaFriends,
	readActors,
	writtenByActorsSource
} from './friends';
import { watchIndexStatements } from './indexes';

const ALICE = 'did:plc:alice';
const BOB = 'did:plc:bob';
const CAROL = 'did:plc:carol';
let sqlite: DatabaseSync;
let db: Database;
let sqls: { sql: string; bindings: unknown[] }[];
let counter = 0;

beforeEach(() => {
	sqlite = new DatabaseSync(':memory:');
	sqls = [];
	db = {
		prepare: (sql: string) => ({
			bind: (...bindings: unknown[]) => ({
				all: async () => {
					sqls.push({ sql, bindings });
					return { results: sqlite.prepare(sql).all(...(bindings as string[])) };
				}
			})
		})
	} as unknown as Database;
	for (const collection of ['review', 'list', 'listItem']) {
		sqlite.exec(`CREATE TABLE ${recordsTableName(collection)} (
			uri TEXT PRIMARY KEY, did TEXT NOT NULL, rkey TEXT, cid TEXT, record TEXT,
			time_us INTEGER, indexed_at INTEGER, count_like INTEGER NOT NULL DEFAULT 0)`);
		sqlite.exec(`CREATE INDEX idx_${collection}_did ON ${recordsTableName(collection)}(did)`);
	}
	for (const statement of watchIndexStatements(db)) sqlite.exec(statement);
	sqlite.exec(`CREATE TABLE moderation_hidden (
		subject TEXT NOT NULL, kind TEXT NOT NULL, cid TEXT NOT NULL DEFAULT '',
		starts_at INTEGER, exp INTEGER)`);
});

afterEach(() => sqlite.close());

function insert(collection: string, did: string, value: Record<string, unknown>) {
	const rkey = `r${String(++counter).padStart(4, '0')}`;
	const uri = `at://${did}/${collection}/${rkey}`;
	sqlite
		.prepare(
			`INSERT INTO ${recordsTableName(collection)} (uri, did, rkey, cid, record, time_us, indexed_at)
			 VALUES (?, ?, ?, 'cid', ?, ?, 0)`
		)
		.run(uri, did, rkey, JSON.stringify(value), counter);
	return uri;
}

function review(did: string, tmdbId: string, createdAt: string, rating: number, extra = {}) {
	return insert('review', did, {
		creativeWorkType: 'movie',
		identifiers: { tmdbId },
		title: `Film ${tmdbId}`,
		posterUrl: `https://image.tmdb.org/t/p/w500/${tmdbId}.jpg`,
		createdAt,
		rating,
		...extra
	});
}

function watchedItem(did: string, listUri: string, tmdbId: string, extra = {}) {
	return insert('listItem', did, {
		listUri,
		creativeWorkType: 'movie',
		identifiers: { tmdbId },
		title: `Film ${tmdbId}`,
		addedAt: '2026-11-01T12:00:00.000Z',
		...extra
	});
}

const ids = (items: { tmdbId: number }[]) => items.map((item) => item.tmdbId);

describe('readActors', () => {
	it('accepts repeated and comma-separated DIDs and drops duplicates', () => {
		const params = new URLSearchParams();
		params.append('actors', `${ALICE},${BOB}`);
		params.append('actors', ALICE);
		expect(readActors(params)).toEqual([ALICE, BOB]);
	});

	it('rejects handles', () => {
		expect(readActors(new URLSearchParams({ actors: 'alice.test' }))).toBeUndefined();
	});
});

describe('friends activity', () => {
	it('returns the newest logs of the given people only, newest watch first', async () => {
		review(ALICE, '1', '2026-11-01T12:00:00.000Z', 8);
		review(BOB, '2', '2026-11-03T12:00:00.000Z', 6, { text: 'Good' });
		review(CAROL, '3', '2026-11-04T12:00:00.000Z', 10);
		const items = await queryActivity(db, [ALICE, BOB], 10);
		expect(ids(items)).toEqual([2, 1]);
		expect(items[0]).toMatchObject({
			did: BOB,
			kind: 'review',
			rating: 6,
			hasText: true,
			isRevisit: false,
			watchedAt: '2026-11-03T12:00:00.000Z',
			posterUrl: 'https://image.tmdb.org/t/p/w500/2.jpg'
		});
	});

	it('shows a person once per title, with their latest log', async () => {
		review(ALICE, '1', '2026-10-01T12:00:00.000Z', 6);
		review(ALICE, '1', '2026-11-02T12:00:00.000Z', 9, { isRevisit: true });
		review(BOB, '1', '2026-11-01T12:00:00.000Z', 4);
		const items = await queryActivity(db, [ALICE, BOB], 10);
		expect(items.map((item) => [item.did, item.tmdbId, item.rating, item.isRevisit])).toEqual([
			[ALICE, 1, 9, true],
			[BOB, 1, 4, false]
		]);
	});

	it('keeps reviews without stars but drops rating 0', async () => {
		review(ALICE, '1', '2026-11-01T12:00:00.000Z', 0, { text: 'Hmm' });
		const [item] = await queryActivity(db, [ALICE], 10);
		expect(item.rating).toBeUndefined();
		expect(item.hasText).toBe(true);
	});

	it('includes watched-list items but not plain markers of reviewed titles', async () => {
		const watched = insert('list', ALICE, { name: 'Watched Movies', listType: 'watched_movies' });
		const other = insert('list', ALICE, { name: 'Watchlist', listType: 'movie_watchlist' });
		watchedItem(ALICE, watched, '5', { completedAt: '2026-11-05T12:00:00.000Z' });
		review(ALICE, '6', '2026-10-01T12:00:00.000Z', 7);
		watchedItem(ALICE, watched, '6', {
			addedAt: '2026-11-06T12:00:00.000Z',
			completedAt: '2026-11-06T12:00:00.000Z'
		});
		watchedItem(ALICE, other, '7');
		const items = await queryActivity(db, [ALICE], 10);
		expect(items.map((item) => [item.tmdbId, item.kind])).toEqual([
			[5, 'watched'],
			[7, 'watchlist'],
			[6, 'review']
		]);
	});

	it.each(['', 'cid', 'old'])(
		'checks parent-list visibility for activity and title logs (hidden CID %j)',
		async (cid) => {
			const list = insert('list', ALICE, { listType: 'watched_movies' });
			watchedItem(ALICE, list, '1');
			sqlite
				.prepare("INSERT INTO moderation_hidden (subject, kind, cid) VALUES (?, 'takedown', ?)")
				.run(list, cid);
			const expected = cid === 'old' ? 1 : 0;
			expect(await queryActivity(db, [ALICE], 10)).toHaveLength(expected);
			expect(await queryMediaFriends(db, [ALICE], 'movie', 1)).toHaveLength(expected);
		}
	);

	it('includes liked and watchlist items, dated when they were added', async () => {
		const liked = insert('list', ALICE, { name: 'Liked', listType: 'liked' });
		const watchlist = insert('list', BOB, { name: 'Watchlist', listType: 'watchlist' });
		const shows = insert('list', BOB, { name: 'Shows', listType: 'tv_show_watchlist' });
		const other = insert('list', BOB, { name: 'Best of', listType: 'other' });
		watchedItem(ALICE, liked, '1', { addedAt: '2026-11-03T12:00:00.000Z' });
		watchedItem(BOB, watchlist, '2', {
			addedAt: '2026-11-02T12:00:00.000Z',
			completedAt: '2026-11-09T12:00:00.000Z'
		});
		watchedItem(BOB, shows, '3', { addedAt: '2026-11-01T12:00:00.000Z' });
		watchedItem(BOB, other, '4');
		const items = await queryActivity(db, [ALICE, BOB], 10);
		expect(items.map((item) => [item.did, item.tmdbId, item.kind, item.watchedAt])).toEqual([
			[ALICE, 1, 'liked', '2026-11-03T12:00:00.000Z'],
			[BOB, 2, 'watchlist', '2026-11-02T12:00:00.000Z'],
			[BOB, 3, 'watchlist', '2026-11-01T12:00:00.000Z']
		]);
	});

	it('prefers review > watched > liked > watchlist on the same day, else the latest', async () => {
		const watched = insert('list', ALICE, { name: 'Watched Movies', listType: 'watched_movies' });
		const liked = insert('list', ALICE, { name: 'Liked', listType: 'liked' });
		const watchlist = insert('list', ALICE, { name: 'Watchlist', listType: 'movie_watchlist' });
		// Logged, liked and watchlisted together: the review wins.
		review(ALICE, '1', '2026-11-05T12:00:00.000Z', 8);
		watchedItem(ALICE, liked, '1', { addedAt: '2026-11-05T20:00:00.000Z' });
		watchedItem(ALICE, watchlist, '1', { addedAt: '2026-11-05T21:00:00.000Z' });
		// Watched and liked together: watched wins.
		watchedItem(ALICE, liked, '2', { addedAt: '2026-11-04T13:00:00.000Z' });
		watchedItem(ALICE, watched, '2', { completedAt: '2026-11-04T12:00:00.000Z' });
		// Liked well after the review: the like is the news.
		review(ALICE, '3', '2026-10-01T12:00:00.000Z', 6);
		watchedItem(ALICE, liked, '3', { addedAt: '2026-11-03T12:00:00.000Z' });
		// Watchlisted after an old watch: the watchlist is the news.
		watchedItem(ALICE, watched, '4', { completedAt: '2026-09-01T12:00:00.000Z' });
		watchedItem(ALICE, watchlist, '4', { addedAt: '2026-11-02T12:00:00.000Z' });
		// Watched after watchlisting: watched wins.
		watchedItem(ALICE, watchlist, '5', { addedAt: '2026-08-01T12:00:00.000Z' });
		watchedItem(ALICE, watched, '5', { completedAt: '2026-11-01T12:00:00.000Z' });
		const items = await queryActivity(db, [ALICE], 10);
		expect(items.map((item) => [item.tmdbId, item.kind])).toEqual([
			[1, 'review'],
			[2, 'watched'],
			[3, 'liked'],
			[4, 'watchlist'],
			[5, 'watched']
		]);
	});

	it('ignores future dates, invalid media and hidden accounts, and applies the limit', async () => {
		review(ALICE, '1', '2099-01-01T12:00:00.000Z', 8);
		review(ALICE, 'abc', '2026-11-01T12:00:00.000Z', 8);
		review(ALICE, '2', '2026-11-01T12:00:00.000Z', 8);
		review(ALICE, '3', '2026-11-02T12:00:00.000Z', 8);
		review(BOB, '4', '2026-11-03T12:00:00.000Z', 8);
		sqlite.exec(`INSERT INTO moderation_hidden (subject, kind) VALUES ('${BOB}', 'takedown')`);
		expect(ids(await queryActivity(db, [ALICE, BOB], 1))).toEqual([3]);
		expect(ids(await queryActivity(db, [ALICE, BOB], 10))).toEqual([3, 2]);
	});

	it('filters through the did index with one bound parameter for all DIDs', async () => {
		const actors = Array.from({ length: 2500 }, (_, index) => `did:plc:f${index}`);
		await queryActivity(db, actors, 12);
		const { sql, bindings } = sqls[0];
		expect(bindings.length).toBeLessThan(30);
		const plan = sqlite
			.prepare(`EXPLAIN QUERY PLAN ${sql}`)
			.all(...(bindings as string[]))
			.map((row) => String((row as { detail: string }).detail));
		expect(plan.some((line) => line.includes('idx_watch_review_did_day (did=?'))).toBe(true);
		expect(plan.some((line) => line.includes('idx_watch_listItem_did_latest (did=?'))).toBe(true);
		expect(plan.some((line) => /SCAN records_(review|listItem)\b(?! USING)/.test(line))).toBe(
			false
		);
	});
});

describe('friends activity windows', () => {
	it('returns the same entries as reading the whole history', async () => {
		let seed = 7;
		const random = () => (seed = (seed * 1_664_525 + 1_013_904_223) % 2 ** 32) / 2 ** 32;
		const now = Date.parse('2026-12-08T12:00:00.000Z');
		const daysAgo = (days: number) => new Date(now - days * 86_400_000).toISOString();
		const people = [ALICE, BOB, CAROL];
		const lists = people.flatMap((did) => [
			insert('list', did, { name: 'Watched Movies', listType: 'watched_movies' }),
			insert('list', did, { name: 'Liked', listType: 'liked' }),
			insert('list', did, { name: 'Watchlist', listType: 'movie_watchlist' })
		]);
		for (let i = 0; i < 400; i++) {
			const person = Math.floor(random() * 3);
			const did = people[person];
			const tmdbId = String(1 + Math.floor(random() * 40));
			// Mostly old, some within a day or two of a window edge.
			const age = random() < 0.3 ? 13 + random() * 3 : random() * 900;
			const kind = Math.floor(random() * 4);
			if (kind === 0) review(did, tmdbId, daysAgo(age), Math.floor(random() * 11));
			else {
				const listUri = lists[person * 3 + kind - 1];
				const added = daysAgo(age + (kind === 1 ? random() * 5 : 0));
				watchedItem(did, listUri, tmdbId, {
					addedAt: added,
					...(kind === 1 ? { completedAt: random() < 0.3 ? added : daysAgo(age) } : {})
				});
			}
		}
		for (const limit of [1, 5, 12, 50]) {
			const windowed = await queryActivity(db, people, limit, { now, windows: [14, 90, 400] });
			const full = await queryActivity(db, people, limit, { now, windows: [] });
			expect(windowed).toEqual(full);
			expect(full).toHaveLength(limit);
		}
	});

	it('widens the window until the page is full', async () => {
		const now = Date.parse('2026-12-08T12:00:00.000Z');
		review(ALICE, '1', '2026-12-07T12:00:00.000Z', 8);
		review(ALICE, '2', '2024-01-01T12:00:00.000Z', 8);
		const items = await queryActivity(db, [ALICE], 2, { now, windows: [14] });
		expect(ids(items)).toEqual([1, 2]);
		expect(sqls).toHaveLength(2);
	});
});

describe('friends written reviews source', () => {
	it('restricts to the given DIDs and to reviews with text', async () => {
		review(ALICE, '1', '2026-11-01T12:00:00.000Z', 8, { text: 'Great' });
		review(ALICE, '2', '2026-11-01T12:00:00.000Z', 8, { text: '  ' });
		review(CAROL, '3', '2026-11-01T12:00:00.000Z', 8, { text: 'Also great' });
		const source = await writtenByActorsSource(db, new URLSearchParams({ actors: ALICE }));
		const rows = sqlite
			.prepare(
				`SELECT json_extract(r.record, '$.identifiers.tmdbId') AS id
				   FROM ${recordsTableName('review')} r WHERE ${source.conditions.join(' AND ')}`
			)
			.all(...source.params);
		expect(rows).toEqual([{ id: '1' }]);
	});

	it('rejects invalid actors', async () => {
		await expect(
			writtenByActorsSource(db, new URLSearchParams({ actors: 'alice.test' }))
		).rejects.toThrow();
	});
});

describe('friends who logged a title', () => {
	const friendsOf = (actors: string[], tmdbId = 1) =>
		queryMediaFriends(db, actors, 'movie', tmdbId);

	it('gives each friend once with their latest watch, current rating and latest written review', async () => {
		review(ALICE, '1', '2026-01-01T12:00:00.000Z', 6, { text: 'First take' });
		const latestText = review(ALICE, '1', '2026-03-01T12:00:00.000Z', 0, { text: 'Rewatch' });
		review(ALICE, '1', '2026-02-01T12:00:00.000Z', 9);
		review(BOB, '1', '2026-04-01T12:00:00.000Z', 4);
		review(CAROL, '1', '2026-05-01T12:00:00.000Z', 10);
		review(ALICE, '2', '2026-06-01T12:00:00.000Z', 2);
		expect(await friendsOf([ALICE, BOB])).toEqual([
			{ did: BOB, watchedAt: '2026-04-01T12:00:00.000Z', rating: 4 },
			// Rating 0 on the latest log never replaces the earlier rating.
			{ did: ALICE, watchedAt: '2026-03-01T12:00:00.000Z', rating: 9, reviewUri: latestText }
		]);
	});

	it('takes watch, stars and text from independent events and breaks watch ties by DID', async () => {
		const date = '2026-03-01T12:00:00.000Z';
		const list = insert('list', ALICE, { listType: 'watched' });
		watchedItem(ALICE, list, '1', { completedAt: date });
		watchedItem(CAROL, list, '1'); // Not the list owner.
		review(BOB, '1', date, 0);
		review(ALICE, '1', '2026-02-01', 2, { text: '\t\u00a0' });
		const written = review(ALICE, '1', '2026-01-01', 10, { text: 'First watch' });
		review(ALICE, '1', '2025-01-01', 9, { text: 'Older import with a larger URI' });
		review(ALICE, '1', '2026-02-03', 11);
		review(ALICE, '1', '2026-02-04', 4.5);
		review(ALICE, '1', '2026-02-05', 0, { rating: '8' });
		const hidden = review(ALICE, '1', '2026-04-01', 7, { text: 'Hidden review' });
		sqlite
			.prepare('INSERT INTO moderation_hidden (subject, kind) VALUES (?, ?)')
			.run(hidden, 'takedown');
		expect(await friendsOf([CAROL, BOB, ALICE])).toEqual([
			{ did: ALICE, watchedAt: date, rating: 2, reviewUri: written },
			{ did: BOB, watchedAt: date }
		]);
	});

	it('breaks equal watched times by index time then URI, even for undated logs', async () => {
		const log = (rating: number) => review(ALICE, '1', 'invalid', rating, { text: 'Review' });
		log(9);
		const winner = log(1);
		const older = log(6);
		sqlite
			.prepare('UPDATE records_review SET time_us = CASE WHEN uri = ? THEN 1 ELSE 2 END')
			.run(older);
		expect(await friendsOf([ALICE])).toEqual([{ did: ALICE, rating: 1, reviewUri: winner }]);
	});

	it('includes friends who only marked it watched', async () => {
		const watched = insert('list', BOB, { name: 'Watched Movies', listType: 'watched_movies' });
		const watchlist = insert('list', ALICE, { name: 'Watchlist', listType: 'movie_watchlist' });
		watchedItem(BOB, watched, '1', { completedAt: '2026-11-05T12:00:00.000Z' });
		watchedItem(ALICE, watchlist, '1');
		expect(await friendsOf([ALICE, BOB])).toEqual([
			{ did: BOB, watchedAt: '2026-11-05T12:00:00.000Z' }
		]);
	});

	it('matches TMDB ids stored as numbers or text, but not other spellings', async () => {
		review(ALICE, '1', '2026-11-01T12:00:00.000Z', 8, { identifiers: { tmdbId: 7 } });
		review(BOB, '7', '2026-11-02T12:00:00.000Z', 6);
		review(CAROL, '07', '2026-11-03T12:00:00.000Z', 6);
		expect(
			(await queryMediaFriends(db, [ALICE, BOB, CAROL], 'movie', 7)).map((f) => f.did)
		).toEqual([BOB, ALICE]);
	});

	it('keeps movies and shows with the same TMDB id apart and hides hidden accounts', async () => {
		review(ALICE, '1', '2026-11-01T12:00:00.000Z', 8, { creativeWorkType: 'tv_show' });
		review(BOB, '1', '2026-11-01T12:00:00.000Z', 8);
		sqlite.exec(`INSERT INTO moderation_hidden (subject, kind) VALUES ('${BOB}', 'takedown')`);
		expect(await friendsOf([ALICE, BOB])).toEqual([]);
		expect(await queryMediaFriends(db, [ALICE, BOB], 'tv_show', 1)).toHaveLength(1);
	});

	it('filters through the did index with one bound parameter for all DIDs', async () => {
		const actors = Array.from({ length: 2500 }, (_, index) => `did:plc:f${index}`);
		await friendsOf(actors);
		const { sql, bindings } = sqls[0];
		expect(bindings.length).toBeLessThan(20);
		const plan = sqlite
			.prepare(`EXPLAIN QUERY PLAN ${sql}`)
			.all(...(bindings as string[]))
			.map((row) => String((row as { detail: string }).detail));
		// Joining the ranked lanes used to scan each one again for every friend.
		expect(plan.some((line) => /SCAN (rated|written) LEFT-JOIN/.test(line))).toBe(false);
		// Per person and title, not each person's whole history.
		expect(
			plan.some((line) =>
				line.includes('idx_watch_review_did_media (did=? AND <expr>=? AND <expr>=?)')
			)
		).toBe(true);
		expect(plan.some((line) => /SCAN records_(review|listItem)\b(?! USING)/.test(line))).toBe(
			false
		);
	});

	it('validates the request', async () => {
		const config = { collections: {} } as never;
		const call = (params: Record<string, string>) =>
			mediaFriendsResponse(db, new URLSearchParams(params), config);
		expect(
			(await call({ actors: 'alice.test', creativeWorkType: 'movie', tmdbId: '1' })).status
		).toBe(400);
		expect((await call({ actors: ALICE, creativeWorkType: 'episode', tmdbId: '1' })).status).toBe(
			400
		);
		expect(await (await call({ creativeWorkType: 'movie', tmdbId: '1' })).json()).toEqual({
			items: [],
			profiles: []
		});
	});
});
