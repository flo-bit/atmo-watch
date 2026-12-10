import { error } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
	getDiaryPage: vi.fn(),
	loadProfileRoute: vi.fn(),
	profileRouteDid: vi.fn()
}));
vi.mock('$lib/diary.server', () => ({ getDiaryPage: mocks.getDiaryPage }));
vi.mock('$lib/profile-route.server', () => ({
	loadProfileRoute: mocks.loadProfileRoute,
	profileRouteDid: mocks.profileRouteDid
}));
import { load } from './+page.server';

const DID = 'did:plc:nobody';

function runLoad() {
	return load({
		params: { actor: DID },
		url: new URL(`https://atmo.watch/profile/${DID}/diary`)
	} as unknown as Parameters<typeof load>[0]);
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	mocks.profileRouteDid.mockResolvedValue(DID);
});

describe('diary load', () => {
	it('is a 404 for a missing profile, even when its diary failed first', async () => {
		mocks.getDiaryPage.mockRejectedValue(new Error('Contrail 400'));
		mocks.loadProfileRoute.mockImplementation(async () => {
			await new Promise((resolve) => setTimeout(resolve, 10));
			error(404, 'Profile not found');
		});
		await expect(runLoad()).rejects.toMatchObject({ status: 404 });
	});

	it('is a 502 when only the diary fails', async () => {
		mocks.getDiaryPage.mockRejectedValue(new Error('Contrail 500'));
		mocks.loadProfileRoute.mockResolvedValue({ did: DID, handle: 'nobody.test' });
		await expect(runLoad()).rejects.toMatchObject({ status: 502 });
	});

	it('returns the diary page', async () => {
		mocks.getDiaryPage.mockResolvedValue({ entries: [], cursor: null });
		mocks.loadProfileRoute.mockResolvedValue({ did: DID, handle: 'nobody.test' });
		expect(await runLoad()).toEqual({ entries: [], cursor: null, firstPage: true });
	});
});
