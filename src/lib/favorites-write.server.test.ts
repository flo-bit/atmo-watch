import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LIST_COLLECTION as LIST, LIST_ITEM_COLLECTION as ITEM } from '@atmo-dev/kit/watch-data';
import { date, did, WatchRepo, type Row } from './testing/watch-repo';
const mocks = vi.hoisted(() => ({
	locals: {} as Record<string, unknown>,
	notify: vi.fn(),
	metadata: vi.fn()
}));
vi.mock('$app/server', () => ({
	command: (schema: object, handler?: object) =>
		Object.assign(handler ?? schema, { __: { type: 'command' } }),
	getRequestEvent: () => ({ locals: mocks.locals })
}));
vi.mock('$lib/contrail-client.server', () => ({ contrail: { post: mocks.notify } }));
vi.mock('$lib/tmdb.server', () => ({ getReviewRecordMetadata: mocks.metadata }));
import { saveFavorites, loadFavoriteDraft } from './list-write.remote';
let repo: WatchRepo;
const movie = (tmdbId: number) => ({
	creativeWorkType: 'movie' as const,
	tmdbId,
	title: `Film ${tmdbId}`
});
function favoriteList(ids: number[], listType = 'favorites') {
	const list = repo.seed(LIST, {
		name: 'Favorites',
		description: 'kept',
		createdAt: date,
		listType
	});
	const items = ids.map((id) =>
		repo.seed(ITEM, {
			listUri: list.uri,
			addedAt: date,
			creativeWorkType: 'movie',
			identifiers: { tmdbId: String(id) },
			title: `Film ${id}`
		})
	);
	list.value.itemOrder = items.map((i) => i.uri);
	return { list, items };
}
const order = (list: Row) => repo.rows.get(list.uri)?.value.itemOrder;
const save = async (ids: number[], draft?: Awaited<ReturnType<typeof loadFavoriteDraft>>) =>
	saveFavorites({
		expectedDid: did,
		items: ids.map(movie),
		expected: (draft ?? (await loadFavoriteDraft())).expected
	});
beforeEach(() => {
	vi.resetAllMocks();
	repo = new WatchRepo();
	repo.size = 2;
	mocks.locals = { did, client: repo };
	mocks.notify.mockResolvedValue({ ok: true, data: {} });
	mocks.metadata.mockImplementation((id: number) => ({
		title: `Film ${id}`,
		genres: ['Drama'],
		backdrop: null,
		releaseDate: '2020-01-01T00:00:00Z'
	}));
});
describe('favorite editor', () => {
	it('only tolerates incompatible metadata outside the edited favorites list', async () => {
		const other = favoriteList([8], 'default');
		other.items[0].value.description = null;
		const favorites = favoriteList([1]);
		await save([1, 2]);
		expect(repo.rows.get(other.items[0].uri)).toEqual(other.items[0]);
		favorites.items[0].value.description = null;
		await expect(save([2])).rejects.toMatchObject({ status: 502 });
		expect(repo.post).toHaveBeenCalledTimes(1);
	});
	it('creates an ordered list and its items in one verified commit', async () => {
		await save([1, 2]);
		const [list] = repo.all(LIST);
		const items = repo.all(ITEM);
		expect(list.value).toMatchObject({
			name: 'Favorites',
			listType: 'favorites',
			ordered: true,
			itemOrder: items.map((i) => i.uri)
		});
		expect(items[0].value).toMatchObject({
			listUri: list.uri,
			genres: ['Drama'],
			identifiers: { tmdbId: '1' }
		});
		expect(repo.post).toHaveBeenCalledTimes(1);
		expect(mocks.notify.mock.calls[0][1].input.uris).toEqual([
			...items.map((i) => i.uri),
			list.uri
		]);
	});
	it('edits the newest favorite list only, preserving metadata, later works and non-film order', async () => {
		const older = favoriteList([6]);
		const { items, list } = favoriteList([1, 2, 3, 4, 5, 6]);
		Object.assign(items[5].value, { creativeWorkType: 'book', identifiers: { isbn13: '123' } });
		await save([2, 1, 9, 4]);
		const added = repo.all(ITEM).find((i) => i.value.title === 'Film 9')!;
		expect(order(list)).toEqual([
			items[1].uri,
			items[0].uri,
			added.uri,
			items[3].uri,
			items[4].uri,
			items[5].uri
		]);
		expect(repo.rows.get(list.uri)?.value.description).toBe('kept');
		expect(repo.rows.get(older.list.uri)).toEqual(older.list);
		expect(mocks.metadata).toHaveBeenCalledTimes(1);
	});
	it.each([false, true])(
		'edits the fourth distinct favorite with duplicates (replace: %s)',
		async (replace) => {
			const { list, items } = favoriteList([1, 2, 2, 3, 4, 5]);
			const ordinary = favoriteList([2, 2], 'default');
			repo.rows = new Map([...repo.rows].reverse());
			const draft = await loadFavoriteDraft();
			expect(draft.items.map((i) => i.tmdbId)).toEqual([1, 2, 3, 4]);
			await save(replace ? [1, 2, 3, 9] : [1, 2, 3], draft);
			const added = repo.all(ITEM).find((i) => i.value.title === 'Film 9');
			expect(order(list)).toEqual([
				items[0].uri,
				items[1].uri,
				items[3].uri,
				...(replace ? [added!.uri] : []),
				items[5].uri
			]);
			expect(repo.rows.has(items[2].uri) || repo.rows.has(items[4].uri)).toBe(false);
			for (const entry of [ordinary.list, ...ordinary.items])
				expect(repo.rows.get(entry.uri)).toEqual(entry);
		}
	);
	it.each([
		{ description: 'notes' },
		{ clientExtension: { keep: true } },
		{ identifiers: { tmdbId: '2', custom: 'keep' } },
		{ watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 2 }] }
	])('never discards enriched duplicate %o', async (extra) => {
		const { items } = favoriteList([1, 2, 2]);
		Object.assign(items[2].value, extra);
		await expect(save([1, 2])).rejects.toMatchObject({ status: 409 });
		expect(repo.post).not.toHaveBeenCalled();
	});
	it('rejects stale visible identities, record revisions and list identity before preparation', async () => {
		const { list, items } = favoriteList([1, 2, 3, 4, 5]);
		const draft = await loadFavoriteDraft();
		const original = list.value.itemOrder;
		list.value.itemOrder = [0, 1, 2, 4, 3].map((i) => items[i].uri);
		await expect(save([2, 1, 3, 4], draft)).rejects.toMatchObject({ status: 409 });
		list.value.itemOrder = original;
		items[0].cid = repo.head;
		await expect(save([2, 1, 3, 4], draft)).rejects.toMatchObject({ status: 409 });
		favoriteList([1, 2, 3, 4]);
		await expect(save([2, 1, 3, 4], draft)).rejects.toMatchObject({ status: 409 });
		expect(repo.post).not.toHaveBeenCalled();
		expect(mocks.metadata).not.toHaveBeenCalled();
	});
	it('reconciles all affected URIs on lost response and refuses replay against promoted fifth film', async () => {
		const { list, items } = favoriteList([1, 2, 3, 4, 5]);
		const draft = await loadFavoriteDraft();
		repo.post.mockImplementationOnce((method, options) => {
			repo.apply(method, options);
			throw new Error('lost response');
		});
		await expect(save([1, 2, 3], draft)).rejects.toMatchObject({ status: 409 });
		await expect(save([1, 2, 3], draft)).rejects.toMatchObject({ status: 409 });
		expect(repo.post).toHaveBeenCalledTimes(1);
		expect(repo.rows.has(items[4].uri)).toBe(true);
		expect(mocks.notify.mock.calls[0][1].input.uris).toEqual([list.uri, items[3].uri]);
	});
	it('requires a session', async () => {
		mocks.locals = {};
		await expect(loadFavoriteDraft()).rejects.toMatchObject({ status: 401 });
	});
});
