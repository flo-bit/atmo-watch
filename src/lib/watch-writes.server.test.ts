import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	LIST_COLLECTION as LIST,
	LIST_ITEM_COLLECTION as ITEM,
	REVIEW_COLLECTION as REVIEW
} from '@atmo-dev/kit/watch-data';
import { WatchRepo, date, did, type Row } from './testing/watch-repo';

const mocks = vi.hoisted(() => ({
	locals: {} as Record<string, unknown>,
	notify: vi.fn(),
	metadata: vi.fn()
}));
vi.mock('$app/server', () => ({
	command: (schema: object, run?: object) =>
		Object.assign(run ?? schema, { __: { type: 'command' } }),
	getRequestEvent: () => ({ locals: mocks.locals })
}));
vi.mock('$lib/contrail-client.server', () => ({ contrail: { post: mocks.notify } }));
vi.mock('$lib/tmdb.server', () => ({ getReviewRecordMetadata: mocks.metadata }));
import { rateMedia, saveLog, loadLogDraft, deleteLog } from './review-write.remote';
import { setWatchlistStatus, loadMediaListState } from './list-write.remote';

let repo: WatchRepo;
const media = { creativeWorkType: 'tv_show' as const, tmdbId: 7, title: 'Show' };
const today = date.slice(0, 10);
const title = { creativeWorkType: media.creativeWorkType, identifiers: { tmdbId: '7' } };
const list = (listType = 'watched') =>
	repo.seed(LIST, { name: 'Watched Shows', listType, createdAt: date });
const item = (list: Row, extra = {}) =>
	repo.seed(ITEM, { ...title, listUri: list.uri, addedAt: date, ...extra });
const review = (extra = {}) =>
	repo.seed(REVIEW, { ...title, rating: 7, createdAt: date, ...extra });
const ref = ({ uri, cid }: Row) => ({ uri, cid });
const rate = (rating: number, target?: Row) =>
	rateMedia({ media, today, rating, expected: target ? ref(target) : null });
const select = (selected: boolean, expected: Row[] = []) =>
	setWatchlistStatus({ media, selected, expected: expected.map(ref) });
const log = (rating: number, target?: Row) =>
	saveLog({
		media,
		watchedDate: today,
		rating,
		entryUri: target?.uri,
		entryCid: target?.cid,
		text: '',
		isRevisit: false,
		containsSpoilers: false
	});
beforeEach(() => {
	vi.resetAllMocks();
	repo = new WatchRepo();
	mocks.locals = { did, client: repo };
	mocks.metadata.mockResolvedValue({ title: 'Real show', genres: ['Drama'], backdrop: null });
	mocks.notify.mockResolvedValue({ ok: true, data: {} });
});

describe('rating and diary conversions', () => {
	it('round trips a rating, dated log and stars with retagged identifiers in one batch per command', async () => {
		await rate(8);
		expect(repo.all(ITEM)[0].value).toMatchObject({
			addedAt: date,
			completedAt: date,
			status: '#finished'
		});
		const target = repo.all(REVIEW)[0];
		target.value.identifiers = { $type: `${REVIEW}#identifiers`, tmdbId: '7', other: 'id' };
		const marker = repo.all(ITEM)[0];
		await rate(0, target);
		expect(repo.all(REVIEW)).toHaveLength(0);
		const [unrated] = repo.all(ITEM);
		expect(repo.all(ITEM)).toHaveLength(1);
		expect(unrated.value).toMatchObject({
			completedAt: date,
			identifiers: { $type: `${ITEM}#identifiers`, other: 'id' }
		});
		expect(unrated.value.addedAt).not.toBe(date);
		expect(mocks.notify.mock.calls[1][1].input.uris).toEqual([unrated.uri, marker.uri, target.uri]);
		await rate(9, unrated);
		expect(repo.all(ITEM)).toHaveLength(0);
		expect(repo.all(REVIEW)[0].value).toMatchObject({
			createdAt: date,
			rating: 9,
			title: 'Real show',
			genres: ['Drama'],
			identifiers: { $type: `${REVIEW}#identifiers`, other: 'id' }
		});
		expect(repo.post).toHaveBeenCalledTimes(3);
	});
	it('binds set and clear to distinct displayed revisions across pages and preserves extensions', async () => {
		repo.size = 1;
		const older = review({ createdAt: '2021-01-01T00:00:00Z' });
		const latest = review({ createdAt: '2025-08-01T00:00:00Z', rating: 0, text: 'newer' });
		const fields = { text: '  notes  ', tags: ['a'], isRevisit: true, clientData: { x: 1 } };
		const target = review(fields);
		const state = await loadMediaListState({ ...media, authoritative: true });
		expect(state).toMatchObject({ ratingTarget: ref(target), latestTarget: ref(latest) });
		await expect(rate(9, target)).rejects.toMatchObject({ status: 409 });
		await rate(0, target);
		expect(repo.rows.get(target.uri)?.value).toMatchObject({ ...fields, rating: 0 });
		expect(repo.rows.has(older.uri)).toBe(true);
		await expect(rate(0, target)).rejects.toMatchObject({ status: 409 });
		expect(repo.post).toHaveBeenCalledTimes(1);
	});
	it.each([{ tags: ['a'] }, { isRevisit: true }, { extension: true }])(
		'protects enriched blank ratings %o',
		async (fields) => {
			const target = review(fields);
			await expect(rate(0, target)).rejects.toMatchObject({ status: 409 });
			expect(repo.post).not.toHaveBeenCalled();
		}
	);
	it('refuses enriched promotion in both the title and real diary commands without touching progress', async () => {
		const target = item(list(), {
			completedAt: '2024-01-01T00:00:00Z',
			description: 'my notes',
			watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 2 }]
		});
		await expect(rate(8, target)).rejects.toMatchObject({ status: 409 });
		await expect(log(8, target)).rejects.toMatchObject({ status: 409 });
		expect(repo.post).not.toHaveBeenCalled();
		expect(repo.rows.get(target.uri)).toEqual(target);
	});
	it('converts a plain diary entry with shared metadata and checks the displayed CID on edits and deletes', async () => {
		const target = item(list(), {
			completedAt: '2024-01-01T00:00:00Z',
			mainCredit: 'Director',
			identifiers: { tmdbId: '7', other: 'more', $type: `${ITEM}#identifiers` }
		});
		const draft = await loadLogDraft({ entryUri: target.uri, media });
		expect(draft.entry?.cid).toBe(target.cid);
		const stale = { ...target, cid: repo.head };
		await expect(log(9, stale)).rejects.toMatchObject({ status: 409 });
		await expect(
			deleteLog({ media, entryUri: stale.uri, entryCid: stale.cid })
		).rejects.toMatchObject({ status: 409 });
		await log(9, target);
		expect(repo.all(REVIEW)[0].value).toMatchObject({
			rating: 9,
			mainCredit: 'Director',
			identifiers: { other: 'more', $type: `${REVIEW}#identifiers` }
		});
		expect(repo.all(ITEM)).toHaveLength(0);
		expect(repo.post).toHaveBeenCalledTimes(1);
	});
	it('keeps progress and extended markers during diary logging and rating cleanup', async () => {
		const watched = list();
		const plain = item(watched);
		const progress = item(watched, {
			status: '#in_progress',
			watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 2 }]
		});
		const extended = item(watched, { identifiers: { tmdbId: '7', local: 'keep' } });
		const note = item(watched, { description: 'notes' });
		await log(0);
		expect(repo.rows.has(plain.uri)).toBe(false);
		await rate(0, review());
		for (const entry of [progress, extended, note]) expect(repo.rows.has(entry.uri)).toBe(true);
	});
	it('rejects a conflicting watched name, future date and invalid replacement before committing', async () => {
		list('favorites');
		await expect(rate(8)).rejects.toMatchObject({ status: 409 });
		await expect(
			rateMedia({ media, rating: 8, expected: null, today: '2999-01-01' })
		).rejects.toMatchObject({ status: 400 });
		list();
		mocks.metadata.mockResolvedValue({
			title: 'Invalid',
			genres: [],
			backdrop: null,
			releaseDate: '2020-01-01'
		});
		await expect(rate(0, review())).rejects.toMatchObject({ status: 422 });
		expect(repo.post).not.toHaveBeenCalled();
	});
	it('a lost clear response cannot duplicate the log or clear an older rating on resubmission', async () => {
		const older = review({ createdAt: '2020-01-01T00:00:00Z' });
		const target = review();
		list();
		repo.post.mockImplementationOnce((method, options) => {
			repo.apply(method, options);
			throw new Error('lost response');
		});
		await expect(rate(0, target)).rejects.toMatchObject({ status: 409 });
		await expect(rate(0, target)).rejects.toMatchObject({ status: 409 });
		expect(repo.all(REVIEW)).toEqual([older]);
		expect(repo.all(ITEM)).toHaveLength(1);
		expect(repo.post).toHaveBeenCalledTimes(1);
		expect(mocks.notify.mock.calls[0][1].input.uris).toEqual([repo.all(ITEM)[0].uri, target.uri]);
	});
	it('rejects an incorrect response URI and an unconfirmed notification without retrying', async () => {
		repo.post.mockImplementationOnce((method, options) => {
			const result = repo.apply(method, options);
			const rows = result.data.results!;
			return {
				ok: true,
				data: {
					...result.data,
					results: [
						{ ...rows[0], uri: 'at://did:plc:other/social.popfeed.feed.review/3kaaaaaaaaaaa' },
						...rows.slice(1)
					]
				}
			};
		});
		await expect(rate(7)).rejects.toMatchObject({ status: 409 });
		mocks.notify.mockResolvedValue({ ok: true, data: { errors: ['failure'] } });
		await expect(rate(5, repo.all(REVIEW)[0])).rejects.toMatchObject({ status: 409 });
		expect(repo.post).toHaveBeenCalledTimes(2);
	});
});

describe('watchlist and snapshot boundaries', () => {
	it('commits list and item together, then removes only the displayed compatible copies', async () => {
		const result = await select(true);
		expect(result.targets).toEqual(repo.all(ITEM).map(ref));
		expect(await select(true)).toEqual(result);
		expect(repo.post).toHaveBeenCalledTimes(1);
		expect(repo.all(LIST)[0].value.listType).toBe('tv_show_watchlist');
		expect(repo.post.mock.calls[0][1].input.writes).toHaveLength(2);
		const initial = repo.all(ITEM);
		const extra = item(list('watchlist'));
		const other = item(list('movie_watchlist'));
		await expect(select(false, initial)).rejects.toMatchObject({ status: 409 });
		await select(false, [...initial, extra]);
		expect(repo.all(ITEM)).toEqual([other]);
	});
	it('aborts on list changes during metadata work using the exact snapshot commit', async () => {
		const watched = list('watchlist');
		const before = repo.head;
		mocks.metadata.mockImplementationOnce(() => {
			watched.value.listType = 'favorites';
			list('other');
			return { title: 'Changed', genres: [], backdrop: null };
		});
		await expect(select(true)).rejects.toMatchObject({ status: 409 });
		expect(repo.post.mock.calls[0][1].input.swapCommit).toBe(before);
		expect(repo.all(ITEM)).toHaveLength(0);
	});
	it('blocks deletion of a duplicate with notes', async () => {
		const uri = list('watchlist');
		const entries = [item(uri), item(uri, { description: 'keep' })];
		await expect(select(false, entries)).rejects.toMatchObject({ status: 409 });
		expect(repo.post).not.toHaveBeenCalled();
	});
	it('rejects a failed second page, changed head, wrong owner, missing or malformed CID and invalid record', async () => {
		repo.size = 1;
		const first = list('watchlist');
		list('watchlist');
		repo.get.mockImplementation((method, options) =>
			options.params.cursor ? { ok: false, status: 429 } : repo.page(method, options)
		);
		await expect(select(true)).rejects.toMatchObject({ status: 429 });
		repo.get
			.mockImplementationOnce(() => ({ ok: true, data: { cid: first.cid } }))
			.mockImplementation(repo.page);
		await expect(select(true)).rejects.toMatchObject({ status: 409 });
		const original = { ...first };
		for (const patch of [
			{ uri: first.uri.replace(did, 'did:plc:bob') },
			{ cid: '' },
			{ cid: 'not-a-cid' },
			{ value: { $type: LIST } }
		]) {
			Object.assign(first, original, patch);
			await expect(select(true)).rejects.toMatchObject({ status: 502 });
		}
		expect(repo.post).not.toHaveBeenCalled();
	});
	it('cancels stalled sibling pages, bounds advancing cursors and fails closed', async () => {
		let sibling: AbortSignal | undefined;
		repo.get.mockImplementation((method, options) => {
			if (options.params.collection === ITEM) {
				sibling = options.signal;
				return new Promise(() => {});
			}
			if (options.params.collection === LIST) return { ok: false, status: 503 };
			return repo.page(method, options);
		});
		await expect(select(true)).rejects.toMatchObject({ status: 502 });
		expect(sibling?.aborted).toBe(true);
		let cursor = 0;
		repo.get.mockImplementation((method, options) =>
			options.params.collection === LIST
				? { ok: true, data: { records: [], cursor: String(++cursor) } }
				: repo.page(method, options)
		);
		await expect(select(true)).rejects.toMatchObject({ status: 413 });
		expect(repo.post).not.toHaveBeenCalled();
	});
	it('stops waiting for an unresponsive read and treats a timed-out commit as uncertain', async () => {
		const timeout = AbortSignal.timeout.bind(AbortSignal);
		const timer = vi
			.spyOn(AbortSignal, 'timeout')
			.mockImplementation((ms) => timeout(ms === 6000 || ms === 15000 ? 20 : ms));
		try {
			repo.get.mockImplementationOnce(() => new Promise(() => {}));
			await expect(select(true)).rejects.toMatchObject({ status: 504 });
			expect(repo.get.mock.calls[0][1].signal.aborted).toBe(true);
			expect(repo.post).not.toHaveBeenCalled();
			repo.post.mockImplementationOnce(() => new Promise(() => {}));
			await expect(select(true)).rejects.toMatchObject({ status: 409 });
			expect(repo.post).toHaveBeenCalledTimes(1);
			expect(repo.post.mock.calls[0][1].signal.aborted).toBe(true);
			expect(mocks.notify.mock.calls[0][1].input.uris).toHaveLength(2);
		} finally {
			timer.mockRestore();
		}
	});
	it('scans a 5,000-review / 3,800-item library once, including first watchlist creation', async () => {
		const ordinary = list('default');
		ordinary.value.name = 'ordinary';
		const identifiers = { tmdbId: '1000' };
		for (let i = 0; i < 5000; i++) review({ identifiers });
		for (let i = 0; i < 3800; i++) item(ordinary, { identifiers });
		await rate(9);
		expect(repo.get).toHaveBeenCalledTimes(91);
		repo.get.mockClear();
		await select(true);
		expect(repo.get).toHaveBeenCalledTimes(42);
		expect(repo.post).toHaveBeenCalledTimes(2);
	});
	it('requires a session', async () => {
		mocks.locals = {};
		await expect(rate(1)).rejects.toMatchObject({ status: 401 });
		await expect(select(true)).rejects.toMatchObject({ status: 401 });
	});
});
