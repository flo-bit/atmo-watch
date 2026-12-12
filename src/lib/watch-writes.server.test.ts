import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	LIST_COLLECTION as LIST,
	LIST_ITEM_COLLECTION as ITEM,
	REVIEW_COLLECTION as REVIEW
} from '@atmo-dev/kit/watch-data';

const mocks = vi.hoisted(() => ({
	locals: {} as Record<string, unknown>,
	post: vi.fn(),
	authenticated: vi.fn(),
	notify: vi.fn(),
	metadata: vi.fn(),
	get: vi.fn()
}));
vi.mock('$app/server', () => ({
	command: (_schema: unknown, handler: (...args: unknown[]) => unknown) =>
		Object.assign(handler, { __: { type: 'command' } }),
	getRequestEvent: () => ({ locals: mocks.locals })
}));
vi.mock('$lib/contrail-client.server', () => ({
	contrail: { authenticated: mocks.authenticated, post: mocks.notify }
}));
vi.mock('$lib/tmdb.server', () => ({ getReviewRecordMetadata: mocks.metadata }));
vi.mock('@svelte-atproto/oauth/helper', () => {
	let tid = 0;
	return { createTID: () => `tid${++tid}` };
});
import { rateMedia } from './review-write.remote';
import { setWatchlistStatus } from './list-write.remote';

const did = 'did:plc:alice';
const media = { creativeWorkType: 'tv_show' as const, tmdbId: 7, title: 'Show' };
const today = '2025-03-05';
const date = `${today}T12:00:00.000Z`;
const rate = (rating: number) => rateMedia({ media, today, rating });
const select = (selected: boolean) => setWatchlistStatus({ media, selected });
const title = { creativeWorkType: 'tv_show', identifiers: { tmdbId: '7' } };
type Value = Record<string, unknown>;
type Entry = { uri: string; cid: string; value: Value };
const repo = new Map<string, Entry>();
function seed(collection: string, key: string, fields: Value) {
	const uri = `at://${did}/${collection}/${key}`;
	const entry = { uri, cid: `cid-${key}`, value: { $type: collection, ...fields } };
	repo.set(uri, entry);
	return uri;
}
const list = (listType = 'watched', key = 'l') =>
	seed(LIST, key, { name: 'Watched Shows', listType, createdAt: date });
const item = (listUri: string, fields: Value = {}, key = 'i') =>
	seed(ITEM, key, { ...title, listUri, addedAt: date, ...fields });
const review = (fields: Value = {}, key = 'r') =>
	seed(REVIEW, key, { ...title, createdAt: date, rating: 7, ...fields });
const all = (collection: string) => [...repo.values()].filter((r) => r.value.$type === collection);
function page(_method: string, { params }: { params: { collection: string; cursor?: string } }) {
	const rows = all(params.collection);
	const index = Number(params.cursor ?? 0);
	return {
		ok: true,
		data: {
			records: rows.slice(index, index + 1),
			cursor: rows.length > index + 1 ? String(index + 1) : undefined
		}
	};
}
type Input = { repo: string; collection: string; rkey: string; record: Value; swapRecord?: string };
function write(method: string, { input }: { input: Input }) {
	const uri = `at://${input.repo}/${input.collection}/${input.rkey}`;
	expect(input.repo).toBe(did);
	if (method.endsWith('createRecord')) expect(repo.has(uri)).toBe(false);
	else expect(input.swapRecord).toBe(repo.get(uri)?.cid);
	const cid = `saved-${mocks.post.mock.calls.length}`;
	if (method.endsWith('deleteRecord')) repo.delete(uri);
	else repo.set(uri, { uri, cid, value: input.record });
	return { ok: true, data: { uri, cid } };
}
beforeEach(() => {
	vi.resetAllMocks();
	repo.clear();
	mocks.locals = { did, client: { get: mocks.get } };
	mocks.get.mockImplementation(page);
	mocks.metadata.mockResolvedValue({ title: 'Real show', genres: ['Drama'], backdrop: null });
	mocks.authenticated.mockReturnValue({ post: mocks.post });
	mocks.post.mockImplementation(write);
	mocks.notify.mockResolvedValue({ ok: true, data: {} });
});

describe('title-page rating', () => {
	it('creates stars and a marker, clears to a dated log and promotes it back', async () => {
		await rate(8);
		expect(all(ITEM)[0].value).toMatchObject({
			addedAt: date,
			completedAt: date,
			status: '#finished'
		});
		all(REVIEW)[0].value.identifiers = { $type: `${REVIEW}#identifiers`, tmdbId: '7', other: 'id' };
		await rate(0);
		expect(all(REVIEW)).toHaveLength(0);
		expect(all(ITEM)).toHaveLength(1);
		expect(all(ITEM)[0].value).toMatchObject({
			completedAt: date,
			identifiers: { $type: `${ITEM}#identifiers`, other: 'id' }
		});
		expect(all(ITEM)[0].value.addedAt).not.toBe(date);
		await rate(9);
		expect(all(ITEM)).toHaveLength(0);
		expect(all(REVIEW)[0].value).toMatchObject({
			createdAt: date,
			rating: 9,
			title: 'Real show',
			genres: ['Drama'],
			identifiers: { $type: `${REVIEW}#identifiers`, other: 'id' }
		});
	});
	it('clears only the latest rated review across pages, preserving text and unknown fields', async () => {
		const older = review({ createdAt: '2021-01-01T00:00:00Z' }, 'older');
		review({ createdAt: '2026-01-01T00:00:00Z', rating: 0, text: 'newer' }, 'newer');
		const fields = { text: '  notes  ', tags: ['a'], isRevisit: true, clientData: { x: 1 } };
		const target = review(fields);
		await rate(0);
		expect(repo.get(target)?.value).toMatchObject({ ...fields, rating: 0 });
		expect(repo.get(older)?.value.rating).toBe(7);
		expect(mocks.post).toHaveBeenCalledTimes(1);
	});
	it.each([{ tags: ['a'] }, { isRevisit: true }, { extension: true }])(
		'refuses lossy conversion of %o',
		async (fields) => {
			review(fields);
			await expect(rate(0)).rejects.toMatchObject({ status: 409 });
			expect(mocks.post).not.toHaveBeenCalled();
		}
	);
	it('retains episode progress, notes and extended markers; blocks enriched log promotion', async () => {
		const uri = list();
		review();
		const progress = item(uri, {
			status: '#in_progress',
			watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 2 }]
		});
		const extra = item(uri, { identifiers: { tmdbId: '7', local: 'keep' } }, 'extra');
		await rate(0);
		expect(repo.has(progress) && repo.has(extra)).toBe(true);
		item(uri, { description: 'keep', completedAt: '2026-02-01T00:00:00Z' }, 'note');
		await expect(rate(7)).rejects.toMatchObject({ status: 409 });
		expect(all(REVIEW)).toHaveLength(0);
	});
	it('refuses a conflicting watched name and invalid replacement before cleanup', async () => {
		list('favorites');
		await expect(rate(8)).rejects.toMatchObject({ status: 409 });
		list();
		review();
		mocks.metadata.mockResolvedValue({
			title: 'Invalid',
			genres: [],
			backdrop: null,
			releaseDate: '2020-01-01'
		});
		await expect(rate(0)).rejects.toMatchObject({ status: 422 });
		expect(mocks.post).not.toHaveBeenCalled();
	});
	it('stops after a conditional delete conflict, reconciling without replaying the clear', async () => {
		const marker = item(list());
		const original = review();
		mocks.post
			.mockImplementationOnce(write)
			.mockResolvedValueOnce({ ok: false, status: 400, data: { error: 'InvalidSwap' } });
		await expect(rate(0)).rejects.toMatchObject({ status: 409 });
		expect(repo.has(original)).toBe(true);
		expect(mocks.post).toHaveBeenCalledTimes(2);
		expect(mocks.notify).toHaveBeenCalledWith('watch.atmo.notifyOfUpdate', {
			input: { uris: [all(ITEM)[1].uri, marker] }
		});
	});
	it('reconciles a missed index notification without repeating a successful put', async () => {
		const uri = review({ text: 'latest' });
		mocks.authenticated.mockImplementationOnce((_client, { onNotificationError }) => ({
			post: (method: string, options: { input: Input }) => {
				const saved = write(method, options);
				onNotificationError();
				return saved;
			}
		}));
		await rate(0);
		expect(repo.get(uri)?.value.rating).toBe(0);
		expect(mocks.notify).toHaveBeenCalledWith('watch.atmo.notifyOfUpdate', {
			input: { uris: [uri] }
		});
	});
	it('rejects overlapping clears instead of queuing one against an older rating', async () => {
		const older = review({ createdAt: '2021-01-01T00:00:00Z' }, 'older');
		review({ text: 'latest' });
		const first = rate(0);
		await expect(rate(0)).rejects.toMatchObject({ status: 409 });
		await first;
		expect(repo.get(older)?.value.rating).toBe(7);
		expect(mocks.post).toHaveBeenCalledTimes(1);
	});
	it('never deletes an original after an unexpected replacement URI', async () => {
		list();
		const original = review();
		mocks.post.mockResolvedValueOnce({
			ok: true,
			data: { uri: 'at://did:plc:other/social.popfeed.feed.listItem/x', cid: 'cid' }
		});
		await expect(rate(0)).rejects.toMatchObject({ status: 409 });
		expect(repo.has(original)).toBe(true);
		expect(mocks.post).toHaveBeenCalledTimes(1);
	});
});

describe('watchlist', () => {
	it('creates and rechecks, skips existing membership and removes all compatible copies', async () => {
		await select(true);
		await select(true);
		expect(all(LIST)[0].value.listType).toBe('tv_show_watchlist');
		expect(all(ITEM)).toHaveLength(1);
		item(list('watchlist', 'generic'));
		const other = item(list('movie_watchlist', 'movie'), {}, 'other');
		await select(false);
		expect(all(ITEM).map((i) => i.uri)).toEqual([other]);
	});
	it('does not use a list retyped after creation', async () => {
		mocks.post.mockImplementationOnce((method, options) => {
			const result = write(method, options);
			repo.get(result.data.uri)!.value = { ...options.input.record, listType: 'favorites' };
			return result;
		});
		await expect(select(true)).rejects.toMatchObject({ status: 409 });
		expect(all(ITEM)).toHaveLength(0);
	});
	it('reconciles an uncertain delete without replaying it or deleting later copies', async () => {
		const uri = list('watchlist');
		const first = item(uri);
		const second = item(uri, {}, 'second');
		const last = item(uri, {}, 'last');
		mocks.post.mockImplementationOnce(write).mockImplementationOnce((method, options) => {
			write(method, options);
			throw new Error('Lost the response');
		});
		await expect(select(false)).rejects.toMatchObject({ status: 409 });
		expect(all(ITEM).map((i) => i.uri)).toEqual([last]);
		expect(mocks.notify).toHaveBeenCalledWith('watch.atmo.notifyOfUpdate', {
			input: { uris: [first, second] }
		});
	});
	it('refuses the entire removal if one duplicate has a note', async () => {
		const uri = list('watchlist');
		item(uri);
		item(uri, { description: 'notes' }, 'duplicate');
		await expect(select(false)).rejects.toMatchObject({ status: 409 });
		expect(mocks.post).not.toHaveBeenCalled();
	});
	it('rejects a failed second page, wrong owner, missing CID and invalid record instead of planning on absence', async () => {
		list('watchlist');
		list('watchlist', 'other');
		mocks.get.mockImplementation((method, options) =>
			options.params.cursor ? { ok: false, status: 503 } : page(method, options)
		);
		await expect(select(true)).rejects.toMatchObject({ status: 502 });
		mocks.get.mockImplementation(page);
		const entry = all(LIST)[0];
		const original = { ...entry };
		for (const patch of [
			{ uri: entry.uri.replace('alice', 'bob') },
			{ cid: '' },
			{ value: { $type: LIST } }
		]) {
			Object.assign(entry, original, patch);
			await expect(select(true)).rejects.toMatchObject({ status: 502 });
		}
		expect(mocks.post).not.toHaveBeenCalled();
	});
	it('requires a session for both commands', async () => {
		mocks.locals = {};
		await expect(select(true)).rejects.toMatchObject({ status: 401 });
		await expect(rate(8)).rejects.toMatchObject({ status: 401 });
	});
});
