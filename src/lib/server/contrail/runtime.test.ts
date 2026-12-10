import { afterEach, describe, expect, it, vi } from 'vitest';
import { Contrail } from '@atmo-dev/contrail';
import { applyWatchIndexes } from './indexes';
import { ensureInit, handleContrailRequest } from './runtime';

vi.mock('./indexes', () => ({ applyWatchIndexes: vi.fn().mockResolvedValue(undefined) }));
const request = vi.hoisted(() => ({ locals: null as object | null, waitUntil: vi.fn() }));
vi.mock('$app/server', () => ({
	getRequestEvent: () => {
		if (!request.locals) throw new Error('Not in a request');
		return { locals: request.locals, platform: { context: { waitUntil: request.waitUntil } } };
	}
}));

afterEach(() => {
	request.locals = null;
	request.waitUntil.mockReset();
	vi.restoreAllMocks();
	vi.mocked(applyWatchIndexes).mockClear();
});

describe('embedded Contrail lifecycle', () => {
	it('gives each request its own init while none has finished, then runs none', async () => {
		const finish: Array<() => void> = [];
		const init = vi
			.spyOn(Contrail.prototype, 'init')
			.mockImplementation(() => new Promise<void>((resolve) => finish.push(resolve)));
		const db = {} as D1Database;
		// The first request's init never settles, as when its request ended before it did.
		void ensureInit(db);
		const second = ensureInit(db);
		expect(init).toHaveBeenCalledTimes(2);
		finish[1]();
		const contrail = await second;
		expect(init).toHaveBeenCalledWith(db, { deferModerationPolicyJob: true });
		expect(applyWatchIndexes).toHaveBeenCalledWith(db);

		expect(await ensureInit(db)).toBe(contrail);
		expect(init).toHaveBeenCalledTimes(2);
		// Another binding initializes separately.
		const other = ensureInit({} as D1Database);
		finish[2]();
		expect(await other).not.toBe(contrail);
		expect(init).toHaveBeenCalledTimes(3);
	});

	it('shares one init among the calls of a request, never across requests', async () => {
		const finish: Array<() => void> = [];
		const init = vi
			.spyOn(Contrail.prototype, 'init')
			.mockImplementation(() => new Promise<void>((resolve) => finish.push(resolve)));
		const db = {} as D1Database;
		request.locals = {};
		const first = [ensureInit(db), ensureInit(db), ensureInit(db)];
		expect(init).toHaveBeenCalledTimes(1);
		// It is kept alive past its request for Contrail's own waiters.
		expect(request.waitUntil).toHaveBeenCalledOnce();
		request.locals = {};
		const other = ensureInit(db);
		expect(init).toHaveBeenCalledTimes(2);
		finish[0]();
		await Promise.all(first);
		finish[1]();
		await other;
		await ensureInit(db);
		expect(init).toHaveBeenCalledTimes(2);
	});

	it('runs again after a failed init instead of poisoning the isolate', async () => {
		const init = vi
			.spyOn(Contrail.prototype, 'init')
			.mockRejectedValueOnce(new Error('D1 unavailable'))
			.mockResolvedValue(undefined);
		const db = {} as D1Database;
		await expect(ensureInit(db)).rejects.toThrow('D1 unavailable');
		await expect(ensureInit(db)).resolves.toBeInstanceOf(Contrail);
		expect(init).toHaveBeenCalledTimes(2);
	});

	it('passes the current request binding and bundled lexicons to the handler', async () => {
		vi.spyOn(Contrail.prototype, 'init').mockResolvedValue(undefined);
		const response = Response.json({ records: [] });
		const delegate = vi.fn().mockResolvedValue(response);
		const handler = vi.spyOn(Contrail.prototype, 'handler').mockReturnValue(delegate);
		const request = new Request('https://atmo.watch/xrpc/watch.atmo.video.listRecords');
		const db = {} as D1Database;
		expect(await handleContrailRequest(request, db)).toBe(response);
		expect(handler).toHaveBeenCalledWith(
			expect.objectContaining({ db, lexicons: expect.any(Array) })
		);
		expect(delegate).toHaveBeenCalledWith(request);
	});
});
