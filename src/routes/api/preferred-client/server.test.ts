import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('$lib/atproto/preferred-client.server', () => ({ readPreferredClient: mocks.read }));
import { GET } from './+server';

const request = (did: string | null = 'did:plc:alice') =>
	({ locals: { did, client: did ? {} : null } }) as Parameters<typeof GET>[0];

beforeEach(() => {
	mocks.read.mockReset().mockResolvedValue(null);
});

describe('preferred-client endpoint', () => {
	it('requires a session and is never publicly cached', async () => {
		const response = await GET(request(null));
		expect(response.status).toBe(401);
		expect(response.headers.get('cache-control')).toBe('private, no-store');
		expect(mocks.read).not.toHaveBeenCalled();
	});
	it("returns only the session's own selection", async () => {
		mocks.read.mockResolvedValue({ client: 'mu' });
		const response = await GET(request());
		expect(await response.json()).toEqual({ did: 'did:plc:alice', value: { client: 'mu' } });
		expect(mocks.read).toHaveBeenCalledWith({}, 'did:plc:alice', expect.any(AbortSignal));
		expect(response.headers.get('cache-control')).toBe('private, no-store');
	});
	it('reports a failed read instead of an empty selection', async () => {
		mocks.read.mockRejectedValue(new Error('down'));
		const response = await GET(request());
		expect(response.status).toBe(502);
		expect(response.headers.get('cache-control')).toBe('private, no-store');
	});
});
