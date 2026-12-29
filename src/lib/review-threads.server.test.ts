import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Contrail, createIngestEvent, ingestRecords, type Database } from '@atmo-dev/contrail';
import { createHandler } from '@atmo-dev/contrail/server';
import { createSqliteDatabase } from '@atmo-dev/contrail/sqlite';
import { atmo } from '@atmo-dev/reporting';
import { config } from '$lib/contrail.config';
import { lexicons } from '../../lexicons/generated';
import { getReviewInteractions } from './reviews.server';

const alice = 'did:plc:alice';
const bob = 'did:plc:bob';
const review = `at://${alice}/social.popfeed.feed.review/test`;
const commentUri = (key: string) => `at://${alice}/social.popfeed.feed.comment/${key}`;
const direct = (n: number) => commentUri(`r${n}`);
const likeUri = `at://${bob}/social.popfeed.feed.like/like`;
let dir: string;
let db: Database;
let handler: ReturnType<typeof createHandler>;
const contrail = new Contrail({ ...config, lexicons });
const calls: string[] = [];
let fail = '';

vi.mock('$lib/contrail-client.server', async () => {
	const { Client } = await import('@atcute/client');
	return {
		contrail: new Client({
			handler: (pathname, init) => {
				calls.push(pathname);
				if (fail && pathname.includes(fail)) throw Error('unavailable');
				return handler(new Request(new URL(pathname, 'https://atmo.watch'), init), db);
			}
		}),
		getProjection: async () => ({
			config,
			db: {
				...db,
				prepare(sql: string) {
					if (sql.includes('records_comment')) calls.push(sql);
					if (fail && sql.includes(fail)) throw Error('unavailable');
					return db.prepare(sql);
				}
			}
		})
	};
});

let time = 0;
function event(did: string, collection: string, rkey: string, value: object) {
	return createIngestEvent({
		did,
		collection,
		rkey,
		operation: 'create',
		cid: `bafy${rkey}`,
		value: { $type: collection, ...value },
		timeUs: ++time
	});
}
function comment(key: string, subjectUri: string, date: number, rootUri?: string) {
	return event(alice, 'social.popfeed.feed.comment', key, {
		subjectUri,
		rootUri,
		text: key,
		createdAt: new Date(1700000000000 + date * 1000).toISOString()
	});
}

beforeAll(async () => {
	vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
	dir = mkdtempSync(path.join(tmpdir(), 'watch-threads-'));
	db = createSqliteDatabase(path.join(dir, 'db.sqlite'));
	await contrail.init(db);
	handler = createHandler(contrail, { lexicons });
	await ingestRecords(
		db,
		[
			event(alice, 'app.bsky.actor.profile', 'self', { displayName: 'Alice' }),
			event(alice, 'social.popfeed.actor.profile', 'self', { displayName: 'Other' }),
			event(bob, 'social.popfeed.feed.like', 'like', { subjectUri: review }),
			// Ingested in reverse chronological order. One also matches rootUri=review.
			...Array.from({ length: 100 }, (_, i) =>
				comment(`r${100 - i}`, review, 100 - i, i === 0 ? review : undefined)
			),
			...Array.from({ length: 100 }, (_, i) => comment(`solo${i}`, `${review}2`, i)),
			comment('hidden', review, 110),
			comment('orphan', commentUri('hidden'), 210, review),
			comment('orphan-child', commentUri('orphan'), 211, commentUri('orphan')),
			comment('disconnected', commentUri('solo1'), 212, review),
			comment('overflow', `${review}3`, 1),
			...Array.from({ length: 251 }, (_, i) =>
				comment(`overflow${i}`, commentUri('overflow'), 10 + i, commentUri('overflow'))
			),
			comment('native', direct(100), 200, direct(100)),
			comment('other', direct(100), 201, review),
			comment('nested', commentUri('other'), 202, review),
			comment('mixed', commentUri('native'), 203, review),
			comment('deleted-parent', commentUri('absent'), 204, review),
			comment('hidden-reply', direct(99), 205, direct(99)),
			comment('later', direct(75), 206, review),
			comment('later-child', commentUri('later'), 207, review),
			...Array.from({ length: 211 }, (_, i) => comment(`long${i}`, direct(75), 300 + i, direct(75)))
		],
		contrail.config
	);
	await db.prepare('ANALYZE').run();
	for (const key of ['hidden', 'hidden-reply']) {
		await db
			.prepare(`INSERT INTO moderation_hidden (subject, kind, cid) VALUES (?, 'action', '')`)
			.bind(commentUri(key))
			.run();
	}
});
beforeEach(() => {
	calls.length = 0;
	fail = '';
});
afterAll(() => {
	vi.unstubAllGlobals();
	rmSync(dir, { recursive: true, force: true });
});

describe('review comments', () => {
	it('looks up only matching URIs for 100 roots without replies, even with planner statistics', async () => {
		const result = await getReviewInteractions(`${review}2`, null, 0);
		expect(result.comments).toHaveLength(25);
		expect(result.commentCount).toBe(100);
		expect(calls).toHaveLength(3);
		const sql = calls.find((call) => call.includes('WITH RECURSIVE'))!;
		const plan = await db
			.prepare(`EXPLAIN QUERY PLAN ${sql}`)
			.bind(
				JSON.stringify([direct(100)]),
				1,
				review,
				review,
				review,
				review,
				JSON.stringify([direct(100)]),
				251,
				0
			)
			.all<{ detail: string }>();
		const details = plan.results.map((row) => row.detail).join('\n');
		expect(details).not.toMatch(/SCAN c\b/);
		expect(details).toContain('idx_comment_subjectUri');
		expect(details).toContain('idx_comment_rootUri');
		const count = calls.find((call) => call.includes('AS total FROM thread'))!;
		const countPlan = await db
			.prepare(`EXPLAIN QUERY PLAN ${count}`)
			.bind(review, 1, review, review, review, review)
			.all<{ detail: string }>();
		expect(countPlan.results.map((row) => row.detail).join('\n')).not.toMatch(/SCAN c\b/);
	});
	it('pages direct comments by creation time, batches both conventions and counts visible records once', async () => {
		const first = await getReviewInteractions(review, bob, 3);
		expect(calls.length).toBeLessThanOrEqual(4);
		expect(first).toMatchObject({
			likeCount: 3,
			viewerLikeUri: likeUri,
			commentCount: 320,
			commentPage: 1,
			commentPages: 4
		});
		expect(first.comments.map((c) => c.text)).toEqual([
			'orphan-child',
			'orphan',
			'deleted-parent',
			'mixed',
			'nested',
			'other',
			'native',
			...Array.from({ length: 25 }, (_, i) => `r${100 - i}`)
		]);
		expect(first.comments.every((c) => c.author.displayName === 'Alice')).toBe(true);
		expect(first.comments.every((c) => c.cid === `bafy${c.text}`)).toBe(true);
		const next = await getReviewInteractions(review, null, 3, 2);
		expect(next.comments).toHaveLength(238);
		expect(next.comments.map((c) => c.text)).toEqual(
			expect.arrayContaining(['later', 'later-child', 'long210', 'long0'])
		);
		expect(next.comments.some((c) => first.comments.some((a) => a.uri === c.uri))).toBe(false);
	});
	it('honors trusted moderation on both direct comments and replies', async () => {
		const target = `${review}4`;
		const runtime = contrail.config;
		await ingestRecords(
			db,
			[
				comment('keep', target, 1),
				comment('remove', target, 2),
				comment('remove-reply', commentUri('keep'), 3, commentUri('keep'))
			],
			runtime
		);
		expect((await getReviewInteractions(target, null, 0)).commentCount).toBe(3);
		await ingestRecords(
			db,
			['remove', 'remove-reply'].map((key, index) =>
				event(atmo.group, 'tools.atmo.moderation.action', `3maaaaaaaaaa${index + 2}`, {
					subject: commentUri(key),
					action: '!takedown',
					createdAt: '2026-01-01T00:00:00.000Z'
				})
			),
			runtime
		);
		const result = await getReviewInteractions(target, null, 0);
		expect(result.commentCount).toBe(1);
		expect(result.comments.map((comment) => comment.text)).toEqual(['keep']);
	});
	it('bounds a single large thread without losing replies or changing the total', async () => {
		const first = await getReviewInteractions(`${review}3`, null, 0);
		expect(first).toMatchObject({ commentCount: 252, moreReplies: true, replyPage: 1 });
		expect(first.comments).toHaveLength(251);
		const next = await getReviewInteractions(`${review}3`, null, 0, 1, 2);
		expect(next).toMatchObject({ commentCount: 252, moreReplies: false, replyPage: 2 });
		expect(next.comments).toHaveLength(2);
		expect(new Set([...first.comments, ...next.comments].map((c) => c.uri)).size).toBe(252);
	});
	it('keeps likes and direct comments on reply failure and reports a partial page', async () => {
		fail = 'WITH RECURSIVE';
		const result = await getReviewInteractions(review, bob, 3);
		expect(result).toMatchObject({ viewerLikeUri: likeUri, commentsIncomplete: true });
		expect(result.comments).toHaveLength(25);
	});
	it('keeps likes without claiming there are no comments when the direct lookup fails', async () => {
		fail = 'COUNT(*) OVER';
		const result = await getReviewInteractions(review, bob, 3);
		expect(result).toMatchObject({
			viewerLikeUri: likeUri,
			commentsIncomplete: true,
			commentCount: null,
			comments: []
		});
	});
	it('does not present a page length as the total when counting fails', async () => {
		fail = 'AS total FROM thread';
		const result = await getReviewInteractions(review, null, 3);
		expect(result.commentCount).toBeNull();
		expect(result.comments).toHaveLength(32);
		expect(result.commentPages).toBe(4);
	});
	it('keeps comments when the viewer lookup fails', async () => {
		fail = 'getViewerLikes';
		const result = await getReviewInteractions(review, bob, 3);
		expect(result.comments).toHaveLength(32);
		expect(result.viewerLikeUri).toBeNull();
	});
});
