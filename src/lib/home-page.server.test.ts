import { expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getHomePage: vi.fn(),
	getPopularThisWeek: vi.fn(async () => []),
	getCommunityReviews: vi.fn(async () => ({ reviews: [], cursor: null })),
	loadViewerHome: vi.fn(async () => ({ name: 'Viewer' })),
	loadFriends: vi.fn(() => new Promise(() => {}))
}));
vi.mock('$lib/tmdb.server', () => ({ getHomePage: mocks.getHomePage }));
vi.mock('$lib/home.server', () => mocks);
vi.mock('$lib/home-signed-in.server', () => mocks);
import { load } from '../routes/+page.server';

it('only loads displayed sections, keeping the writer and streamed friends out of public discovery', async () => {
	const context = { waitUntil: vi.fn() };
	const event = (did: string | null) =>
		({
			locals: { did },
			platform: { context },
			cookies: { get: () => '1' }
		}) as unknown as Parameters<typeof load>[0];
	const writer = event('did:plc:viewer');
	expect(await load(writer)).toMatchObject({
		viewer: { name: 'Viewer' },
		friends: expect.any(Promise)
	});
	expect(mocks.loadViewerHome).toHaveBeenCalledWith(writer.locals.did, true, writer.locals);
	expect(mocks.getCommunityReviews).toHaveBeenCalledWith(writer.locals.did, true);
	expect(await load(event(null))).toEqual({
		popularThisWeek: [],
		recentReviews: { reviews: [], cursor: null },
		viewer: null,
		friends: null
	});
	expect(mocks.getCommunityReviews).toHaveBeenLastCalledWith(null, false);
	expect(mocks.loadViewerHome).toHaveBeenCalledOnce();
	expect(mocks.getPopularThisWeek.mock.calls).toEqual([[context], [context]]);
	expect(mocks.getHomePage).not.toHaveBeenCalled();
});
