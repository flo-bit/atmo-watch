import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PREFERRED_CLIENT_COLLECTION } from '@atmo-dev/kit/social';

const mocks = vi.hoisted(() => ({ can: vi.fn(), get: vi.fn(), post: vi.fn() }));
vi.mock('$lib/atproto', () => ({ atproto: { api: { can: mocks.can } } }));
import { actions, load } from './+page.server';

const ALICE = 'did:plc:alice';
type ActionEvent = Parameters<NonNullable<typeof actions.default>>[0];

function event(fields: Record<string, string> = { client: 'mu' }, did: string | null = ALICE) {
	const body = new FormData();
	for (const [key, value] of Object.entries({ viewer: ALICE, ...fields })) body.set(key, value);
	const headers: Record<string, string> = {};
	return {
		headers,
		locals: { did, client: did ? { get: mocks.get, post: mocks.post } : null },
		setHeaders: (values: Record<string, string>) => Object.assign(headers, values),
		request: new Request('https://atmo.watch/settings', { method: 'POST', body })
	};
}
const save = (e: ReturnType<typeof event>) => actions.default!(e as unknown as ActionEvent);
const read = (e: ReturnType<typeof event>) => load(e as never) as Promise<Record<string, unknown>>;

beforeEach(() => {
	vi.resetAllMocks();
	mocks.can.mockResolvedValue(true);
	mocks.get.mockResolvedValue({ ok: false, data: { error: 'RecordNotFound' } });
	mocks.post.mockResolvedValue({ ok: true, data: {} });
});

describe('settings load', () => {
	it('reads the shared record fresh from the PDS, privately', async () => {
		mocks.get.mockResolvedValue({ ok: true, data: { cid: 'c1', value: { client: 'blacksky' } } });
		const e = event();
		expect(await read(e)).toEqual({
			canSave: true,
			preferredClient: { client: 'blacksky' },
			loadFailed: false
		});
		expect(e.headers['cache-control']).toBe('private, no-store');
		expect(mocks.get).toHaveBeenCalledWith(
			'com.atproto.repo.getRecord',
			expect.objectContaining({
				params: { repo: ALICE, collection: PREFERRED_CLIENT_COLLECTION, rkey: 'self' },
				signal: expect.any(AbortSignal)
			})
		);
	});
	it('reports a failed read instead of showing the default as saved', async () => {
		mocks.get.mockResolvedValue({ ok: false, data: { error: 'InternalServerError' } });
		expect(await read(event())).toMatchObject({ preferredClient: null, loadFailed: true });
	});
	it('does nothing for signed-out visitors', async () => {
		expect(await read(event({}, null))).toEqual({
			canSave: false,
			preferredClient: null,
			loadFailed: false
		});
		expect(mocks.get).not.toHaveBeenCalled();
		expect(mocks.can).not.toHaveBeenCalled();
	});
	it('treats a failed permission check as not granted', async () => {
		mocks.can.mockRejectedValue(new Error('refresh failed'));
		expect(await read(event())).toMatchObject({ canSave: false });
	});
});

describe('settings save', () => {
	it('creates the record only if none exists yet', async () => {
		expect(await save(event())).toEqual({
			saved: true,
			did: ALICE,
			preferredClient: { client: 'mu' }
		});
		expect(mocks.post).toHaveBeenCalledExactlyOnceWith('com.atproto.repo.putRecord', {
			input: {
				repo: ALICE,
				collection: PREFERRED_CLIENT_COLLECTION,
				rkey: 'self',
				record: { $type: PREFERRED_CLIENT_COLLECTION, client: 'mu' },
				swapRecord: null
			},
			signal: expect.any(AbortSignal)
		});
	});
	it("keeps other apps' fields, drops a stale custom URL and swaps on the read CID", async () => {
		mocks.get.mockResolvedValue({
			ok: true,
			data: {
				cid: 'c1',
				value: {
					$type: PREFERRED_CLIENT_COLLECTION,
					client: 'custom',
					customUrl: 'https://old.example',
					extra: 1
				}
			}
		});
		await save(event({ client: 'witchsky' }));
		expect(mocks.post.mock.lastCall![1].input).toMatchObject({
			record: { $type: PREFERRED_CLIENT_COLLECTION, client: 'witchsky', extra: 1 },
			swapRecord: 'c1'
		});
		expect(mocks.post.mock.lastCall![1].input.record).not.toHaveProperty('customUrl');
	});
	it('normalizes a custom client URL', async () => {
		await save(event({ client: 'custom', customUrl: ' https://sky.example/app/ ' }));
		expect(mocks.post.mock.lastCall![1].input.record).toEqual({
			$type: PREFERRED_CLIENT_COLLECTION,
			client: 'custom',
			customUrl: 'https://sky.example/app'
		});
	});
	it.each([
		{ client: 'custom', customUrl: 'javascript:alert(1)' },
		{ client: 'custom', customUrl: 'https://sky.example/?q=1' },
		{ client: 'nope' }
	] as Record<string, string>[])('rejects invalid input %o without writing', async (fields) => {
		expect(await save(event(fields))).toMatchObject({ status: 400 });
		expect(mocks.post).not.toHaveBeenCalled();
	});
	it('rejects a signed-out request and a form rendered for another account', async () => {
		expect(await save(event({ client: 'mu' }, null))).toMatchObject({ status: 401 });
		expect(await save(event({ client: 'mu', viewer: 'did:plc:bob' }))).toMatchObject({
			status: 409
		});
		expect(mocks.get).not.toHaveBeenCalled();
		expect(mocks.post).not.toHaveBeenCalled();
	});
	it('asks for permission instead of writing without the grant', async () => {
		mocks.can.mockResolvedValue(false);
		expect(await save(event())).toMatchObject({ status: 403, data: { permission: true } });
		expect(mocks.post).not.toHaveBeenCalled();
	});
	it('reports a concurrent change without retrying', async () => {
		mocks.post.mockResolvedValue({ ok: false, data: { error: 'InvalidSwap' } });
		expect(await save(event())).toMatchObject({ status: 409 });
		expect(mocks.post).toHaveBeenCalledOnce();
	});
	it('does not write when the current record cannot be read', async () => {
		mocks.get.mockResolvedValue({ ok: false, data: { error: 'InternalServerError' } });
		expect(await save(event())).toMatchObject({ status: 502 });
		expect(mocks.post).not.toHaveBeenCalled();
	});
	it('reports other write failures', async () => {
		mocks.post.mockResolvedValue({
			ok: false,
			status: 500,
			data: { error: 'InternalServerError' }
		});
		expect(await save(event())).toMatchObject({ status: 502 });
		mocks.post.mockRejectedValue(new Error('network'));
		expect(await save(event())).toMatchObject({ status: 502 });
	});
});
