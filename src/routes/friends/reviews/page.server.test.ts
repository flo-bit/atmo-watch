import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
	loadFriendReviewsPage: vi.fn(),
	loadMoreFriendReviews: vi.fn()
}));
vi.mock('$lib/home-signed-in.server', () => mocks);
import { load } from './+page.server';
import { GET } from '../../api/friends/reviews/+server';

const VIEWER = 'did:plc:viewer';
const client = {};

beforeEach(() => {
	mocks.loadFriendReviewsPage.mockReset();
	mocks.loadMoreFriendReviews.mockReset();
});

function runLoad(did: string | null) {
	const headers: Record<string, string> = {};
	const result = load({
		locals: { did, client: did ? client : null },
		setHeaders: (values: Record<string, string>) => Object.assign(headers, values)
	} as unknown as Parameters<typeof load>[0]);
	return { result, headers };
}

describe('friends reviews page load', () => {
	it("streams the viewer's first page and keeps it out of shared caches", async () => {
		const page = { reviews: [], cursor: 'next', followsCount: 2, error: false };
		mocks.loadFriendReviewsPage.mockResolvedValue(page);
		const { result, headers } = runLoad(VIEWER);
		const data = (await result) as { reviews: Promise<unknown> };
		expect(await data.reviews).toEqual(page);
		expect(mocks.loadFriendReviewsPage).toHaveBeenCalledWith(VIEWER, client);
		expect(headers['cache-control']).toBe('private, no-store');
	});

	it('has nothing to load when signed out', async () => {
		const { result, headers } = runLoad(null);
		expect(await result).toEqual({ reviews: null });
		expect(mocks.loadFriendReviewsPage).not.toHaveBeenCalled();
		expect(headers['cache-control']).toBe('private, no-store');
	});
});

function get(cursor: string | null, did: string | null = VIEWER) {
	const url = new URL('http://localhost/api/friends/reviews');
	if (cursor !== null) url.searchParams.set('cursor', cursor);
	return GET({ url, locals: { did, client: did ? client : null } } as unknown as Parameters<
		typeof GET
	>[0]);
}

describe('friends reviews API', () => {
	it('returns the next page for the viewer, privately', async () => {
		mocks.loadMoreFriendReviews.mockResolvedValue({ reviews: [], cursor: null });
		const response = await get('c1');
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('private, no-store');
		expect(await response.json()).toEqual({ reviews: [], cursor: null });
		expect(mocks.loadMoreFriendReviews).toHaveBeenCalledWith(VIEWER, client, 'c1');
	});

	it('rejects signed-out and bad requests and reports failures', async () => {
		expect((await get('c1', null)).status).toBe(401);
		expect((await get(null)).status).toBe(400);
		expect((await get('x'.repeat(3_000))).status).toBe(400);
		expect(mocks.loadMoreFriendReviews).not.toHaveBeenCalled();
		vi.spyOn(console, 'error').mockImplementation(() => {});
		mocks.loadMoreFriendReviews.mockRejectedValue(new Error('down'));
		const failed = await get('c1');
		expect(failed.status).toBe(502);
		expect(failed.headers.get('cache-control')).toBe('private, no-store');
	});
});
