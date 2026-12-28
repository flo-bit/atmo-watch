import type { Client } from '@atcute/client';
import { describe, expect, it, vi } from 'vitest';
import { WatchRepo, did } from '$lib/testing/watch-repo';
import { history } from './testing';
import { loadExistingState, writeImportBatch } from './import.server';
import { importRkey, reviewFingerprint } from './keys';
import type { ImportReview } from './plan';

vi.mock('$lib/contrail-client.server', () => ({ contrail: { post: async () => ({ ok: true }) } }));
vi.mock('$lib/tmdb.server', () => ({
	getReviewRecordMetadata: async () => ({ title: 'Movie', genres: [], backdrop: null })
}));
const review: ImportReview = {
	source: 'review:2024-01-01:movie',
	kind: 'review',
	tmdbId: 1,
	title: 'Movie',
	date: '2024-01-01',
	rating: 7,
	isRevisit: false,
	text: '',
	tags: []
};
function setup() {
	const repo = new WatchRepo();
	const ledger = history();
	repo.get.mockImplementation((method, options) => {
		if (method !== 'com.atproto.repo.getRecord') return repo.page(method, options);
		const { collection, rkey } = options.params as { collection: string; rkey: string };
		const row = repo.rows.get(`at://${did}/${collection}/${rkey}`);
		return row
			? { ok: true, data: row }
			: { ok: false, status: 400, data: { error: 'RecordNotFound' } };
	});
	const client = repo as unknown as Client;
	const run = (item = review) => writeImportBatch(client, did, [item], ledger);
	return { repo, ledger, run, client };
}

describe('receipt recovery', () => {
	it.each([429, 400])(
		'releases only the rejected attempt after %i and permits a fresh preview',
		async (status) => {
			const { repo, run, client, ledger } = setup();
			repo.post.mockReturnValueOnce({
				ok: false,
				status,
				data: { error: status === 400 ? 'InvalidSwap' : 'RateLimitExceeded' }
			});
			await expect(run()).rejects.toThrow();
			repo.seed('other', {});
			expect((await loadExistingState(client, did, ledger)).imported).toEqual([]);
			expect(await run()).toMatchObject({ written: 1 });
		}
	);

	it('refuses to create orphaned entries after a parent was removed between batches', async () => {
		const { client, ledger, repo } = setup();
		const list = { name: 'Mine', date: review.date };
		await expect(
			writeImportBatch(
				client,
				did,
				[{ kind: 'listItem', list, tmdbId: 3, title: 'Movie', note: '', date: review.date }],
				ledger
			)
		).rejects.toMatchObject({ status: 409 });
		expect(repo.post).not.toHaveBeenCalled();
	});

	it('retries a rejected 429 once at the same head and skips a committed batch', async () => {
		const { repo, run } = setup();
		repo.post.mockReturnValueOnce({
			ok: false,
			status: 429,
			headers: new Headers({ 'retry-after': '5' })
		});
		await expect(run()).rejects.toMatchObject({ retryAfter: 5 });
		expect(await run()).toMatchObject({ written: 1 });
		expect(await run()).toMatchObject({ skipped: 1 });
		expect(repo.post).toHaveBeenCalledTimes(2);
	});

	it('resumes after PDS success and D1 failure without granting authority or resurrecting a deletion', async () => {
		const { repo, ledger, run, client } = setup();
		vi.spyOn(ledger, 'confirm').mockRejectedValueOnce(new Error('offline'));
		await expect(run()).rejects.toThrow('offline');
		expect(await run()).toMatchObject({ written: 0, skipped: 1 });
		const state = await loadExistingState(client, did, ledger);
		expect(state.importedRecords).toEqual([]);
		expect(state.pending).toEqual([importRkey(review)]);
		repo.rows.clear();
		repo.seed('other', {});
		await expect(run()).rejects.toMatchObject({ status: 409 });
		expect(repo.post).toHaveBeenCalledTimes(1);
	});

	it('does not replay a lost response even when the record is absent and the repo advances', async () => {
		const { repo, run, client, ledger } = setup();
		repo.post.mockImplementationOnce(() => {
			throw new Error('lost response');
		});
		await expect(run()).rejects.toThrow('lost response');
		repo.seed('other', {});
		await expect(run()).rejects.toMatchObject({ status: 409 });
		expect(await run({ ...review, tmdbId: 7 })).toMatchObject({ skipped: 1 });
		expect((await loadExistingState(client, did, ledger)).pendingSources).toEqual([review.source]);
		expect(repo.post).toHaveBeenCalledOnce();
	});

	it('keeps a removed source suppressed on a stale rematch even with a new key', async () => {
		const { repo, run, client, ledger } = setup();
		await run();
		repo.rows.clear();
		repo.seed('other', {});
		expect((await loadExistingState(client, did, ledger)).removedSources).toEqual([review.source]);
		expect(await run({ ...review, tmdbId: 7 })).toMatchObject({ skipped: 1 });
		expect(repo.post).toHaveBeenCalledOnce();
	});

	it('only the winning reservation may write even for simultaneous retries', async () => {
		const { run, repo } = setup();
		await Promise.allSettled([run(), run()]);
		expect(repo.post).toHaveBeenCalledOnce();
		expect(repo.rows.size).toBe(1);
	});

	it('rechecks all fields through the recorded CID, even after preview', async () => {
		const { repo, run, client, ledger } = setup();
		await run();
		const row = [...repo.rows.values()][0];
		const replacement: ImportReview = {
			...review,
			tmdbId: 2,
			replaces: {
				collection: 'review',
				rkey: importRkey(review),
				creativeWorkType: 'movie',
				tmdbId: 1,
				fingerprint: reviewFingerprint(row.value)
			}
		};
		expect((await loadExistingState(client, did, ledger)).importedRecords?.[0].verified).toBe(true);
		row.value.facets = [{ extra: true }];
		row.cid = repo.head;
		expect((await loadExistingState(client, did, ledger)).importedRecords?.[0].verified).toBe(
			false
		);
		expect(await run(replacement)).toMatchObject({ written: 0 });
		expect(repo.post).toHaveBeenCalledTimes(1);
	});

	it('never deletes when a replacement key is already occupied by another record', async () => {
		const { repo, run } = setup();
		await run();
		const original = [...repo.rows.values()][0];
		const replacement: ImportReview = {
			...review,
			tmdbId: 2,
			replaces: {
				collection: 'review',
				rkey: importRkey(review),
				creativeWorkType: 'movie',
				tmdbId: 1,
				fingerprint: reviewFingerprint(original.value)
			}
		};
		const uri = `at://${did}/social.popfeed.feed.review/${importRkey(replacement)}`;
		repo.rows.set(uri, { uri, cid: repo.head, value: { text: 'mine' } });
		await run(replacement);
		expect(repo.rows.get(original.uri)).toEqual(original);
		expect(repo.post).toHaveBeenCalledTimes(1);
	});
});
