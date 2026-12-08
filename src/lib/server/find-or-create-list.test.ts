import { describe, expect, it, vi } from 'vitest';
import { findOrCreateList, oldestFirst } from './find-or-create-list';

type List = { uri: string; listType?: string };
const liked = (rkey: string): List => ({
	uri: `at://did:plc:a/social.popfeed.feed.list/${rkey}`,
	listType: 'liked'
});
const pick = (lists: List[]) => oldestFirst(lists).find((list) => list.listType === 'liked');

describe('findOrCreateList', () => {
	it('uses a known list without reading again', async () => {
		const load = vi.fn();
		const create = vi.fn();
		const list = await findOrCreateList({ known: [liked('3b'), liked('3a')], load, pick, create });
		expect(list).toEqual(liked('3a'));
		expect(load).not.toHaveBeenCalled();
		expect(create).not.toHaveBeenCalled();
	});

	it('reads again right before creating and uses a list made meanwhile', async () => {
		const create = vi.fn();
		const list = await findOrCreateList({
			known: [],
			load: async () => [liked('3c')],
			pick,
			create
		});
		expect(list).toEqual(liked('3c'));
		expect(create).not.toHaveBeenCalled();
	});

	it('settles on the oldest when another request created one at the same time', async () => {
		const repo: List[] = [];
		const load = vi.fn(async () => [...repo]);
		// Two requests race: both see no list, both create one.
		const createA = vi.fn(async () => {
			repo.push(liked('3m'));
			return liked('3m');
		});
		const createB = vi.fn(async () => {
			repo.push(liked('3k'));
			return liked('3k');
		});
		const [a, b] = await Promise.all([
			findOrCreateList({ known: [], load, pick, create: createA }),
			findOrCreateList({ known: [], load, pick, create: createB })
		]);
		expect(a).toEqual(liked('3k'));
		expect(b).toEqual(liked('3k'));
		// The next request creates none.
		const create = vi.fn();
		expect(await findOrCreateList({ load, pick, create })).toEqual(liked('3k'));
		expect(create).not.toHaveBeenCalled();
	});
});
