import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Contrail, recordsTableName, type Database } from '@atmo-dev/contrail';
import { createSqliteDatabase } from '@atmo-dev/contrail/sqlite';
import { config } from '$lib/contrail.config';
import { lexicons } from '../../../lexicons/generated';
import { applyWatchIndexes } from './contrail/indexes';
import { loadPosterStates, MAX_POSTER_STATES } from './poster-states';

const ME = 'did:plc:me';
const OTHER = 'did:plc:other';
let dir: string;
let db: Database;
let counter = 0;
let captured: { sql: string; bindings: unknown[] }[] = [];

async function insert(collection: string, did: string, value: Record<string, unknown>) {
	const rkey = `k${++counter}`;
	const uri = `at://${did}/social.popfeed.feed.${collection}/${rkey}`;
	await db
		.prepare(
			`INSERT INTO ${recordsTableName(collection)} (uri, did, rkey, cid, record, time_us, indexed_at)
			 VALUES (?, ?, ?, 'cid', ?, ?, 0)`
		)
		.bind(uri, did, rkey, JSON.stringify(value), counter)
		.run();
	return uri;
}

const list = (did: string, name: string, listType?: string) =>
	insert('list', did, { name, ...(listType ? { listType } : {}), createdAt: '2026-01-01' });
const item = (did: string, listUri: string, tmdbId: number, extra = {}, type = 'movie') =>
	insert('listItem', did, {
		listUri,
		creativeWorkType: type,
		identifiers: { tmdbId: String(tmdbId) },
		title: `Film ${tmdbId}`,
		addedAt: '2026-02-01T12:00:00.000Z',
		...extra
	});
const review = (did: string, tmdbId: number, rating: number) =>
	insert('review', did, {
		creativeWorkType: 'movie',
		identifiers: { tmdbId: String(tmdbId) },
		title: `Film ${tmdbId}`,
		createdAt: '2026-03-01T12:00:00.000Z',
		rating
	});

const movie = (tmdbId: number) => ({ creativeWorkType: 'movie' as const, tmdbId });

beforeAll(async () => {
	dir = mkdtempSync(path.join(tmpdir(), 'watch-poster-states-'));
	db = createSqliteDatabase(path.join(dir, 'db.sqlite'));
	await new Contrail({ ...config, lexicons }).init(db);
	await applyWatchIndexes(db);

	const watched = await list(ME, 'Watched Movies', 'watched');
	const liked = await list(ME, 'Liked', 'liked');
	const watchlist = await list(ME, 'Watchlist', 'movie_watchlist');
	const showWatchlist = await list(ME, 'Shows', 'tv_show_watchlist');
	const custom = await list(ME, 'Comfort films');
	// 1: watched marker, liked. 2: watchlisted. 3: reviewed (diary entry).
	// 4: only in a custom list. 5: a dated watch (diary entry, no review).
	await item(ME, watched, 1);
	await item(ME, liked, 1);
	await item(ME, watchlist, 2);
	await review(ME, 3, 8);
	await item(ME, custom, 4);
	await item(ME, watched, 5, { completedAt: '2025-05-05T12:00:00.000Z' });
	// The same IDs as shows, and someone else's records, change nothing.
	await item(ME, showWatchlist, 1, {}, 'tv_show');
	const theirs = await list(OTHER, 'Liked', 'liked');
	await item(OTHER, theirs, 2);
	await review(OTHER, 4, 10);
	await db.prepare('ANALYZE').run();
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('loadPosterStates', () => {
	it("returns the viewer's toggles for every title asked for", async () => {
		const states = await loadPosterStates(db, ME, [1, 2, 3, 4, 5, 6].map(movie));
		expect(states).toEqual({
			'movie:1': { watched: true, liked: true, watchlisted: false, diaryEntries: 0 },
			'movie:2': {
				watched: false,
				liked: false,
				watchlisted: true,
				watchlistTargets: [{ uri: `at://${ME}/social.popfeed.feed.listItem/k8`, cid: 'cid' }],
				diaryEntries: 0
			},
			'movie:3': { watched: true, liked: false, watchlisted: false, diaryEntries: 1 },
			'movie:4': { watched: false, liked: false, watchlisted: false, diaryEntries: 0 },
			'movie:5': { watched: true, liked: false, watchlisted: false, diaryEntries: 1 },
			'movie:6': { watched: false, liked: false, watchlisted: false, diaryEntries: 0 }
		});
	});

	it('keeps movies and shows with the same ID apart', async () => {
		const states = await loadPosterStates(db, ME, [
			movie(1),
			{ creativeWorkType: 'tv_show', tmdbId: 1 }
		]);
		expect(states['tv_show:1']).toEqual({
			watched: false,
			liked: false,
			watchlisted: true,
			watchlistTargets: [{ uri: `at://${ME}/social.popfeed.feed.listItem/k12`, cid: 'cid' }],
			diaryEntries: 0
		});
		expect(states['movie:1'].watchlisted).toBe(false);
	});

	it('answers nothing for no titles and caps the batch', async () => {
		expect(await loadPosterStates(db, ME, [])).toEqual({});
		const many = Array.from({ length: MAX_POSTER_STATES + 20 }, (_, index) => movie(index + 1));
		expect(Object.keys(await loadPosterStates(db, ME, many))).toHaveLength(MAX_POSTER_STATES);
	});

	it('reads items and reviews through the per-person media indexes', async () => {
		captured = [];
		const recorded = {
			...db,
			prepare(sql: string) {
				const statement = db.prepare(sql);
				return {
					...statement,
					bind(...bindings: unknown[]) {
						captured.push({ sql, bindings });
						return statement.bind(...bindings);
					}
				};
			}
		} as Database;
		await loadPosterStates(recorded, ME, [1, 2, 3].map(movie));
		const plans = await Promise.all(
			captured.map(async ({ sql, bindings }) =>
				(
					await db
						.prepare(`EXPLAIN QUERY PLAN ${sql}`)
						.bind(...bindings)
						.all<{ detail: string }>()
				).results
					.map((row) => row.detail)
					.join('\n')
			)
		);
		const all = plans.join('\n');
		expect(all).toMatch(/idx_watch_listItem_did_media/);
		expect(all).toMatch(/idx_watch_review_did_media/);
	});
});
