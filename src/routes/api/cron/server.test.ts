import { beforeEach, describe, expect, it, vi } from 'vitest';
const runIngestion = vi.hoisted(() => vi.fn());
const refreshPopular = vi.hoisted(() => vi.fn());
const publisher = vi.hoisted(() => vi.fn());
const waitUntil = vi.fn();
vi.mock('$lib/server/mentions', () => ({ publisher }));
vi.mock('$lib/server/sky-ranking', () => ({ refreshPopular }));
vi.mock('$lib/server/contrail/cron', () => ({ runIngestion }));
import { POST } from './+server';

function invoke(secret?: string, header?: string) {
	return POST({
		request: new Request('http://localhost/api/cron', {
			method: 'POST',
			headers: header ? { 'X-Cron-Secret': header } : {}
		}),
		platform: { env: { DB: {}, CRON_SECRET: secret }, context: { waitUntil } }
	} as unknown as Parameters<typeof POST>[0]);
}

beforeEach(() => {
	runIngestion.mockReset();
	publisher.mockReset();
	refreshPopular.mockReset();
	waitUntil.mockReset();
});

describe('cron authentication and failure reporting', () => {
	it('rejects missing/unconfigured/wrong secrets before touching storage', async () => {
		for (const [secret, header] of [
			[undefined, undefined],
			['secret', undefined],
			['secret', 'wrong']
		]) {
			expect((await invoke(secret, header)).status).toBe(401);
		}
		expect(runIngestion).not.toHaveBeenCalled();
	});

	it('isolates an enabled ranking refresh from the authenticated ingestion response', async () => {
		publisher.mockReturnValue('did:plc:test');
		refreshPopular.mockRejectedValue(new Error('offline'));
		const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			expect((await invoke('secret', 'wrong')).status).toBe(401);
			expect(waitUntil).not.toHaveBeenCalled();
			expect((await invoke('secret', 'secret')).status).toBe(200);
			expect(waitUntil).toHaveBeenCalledOnce();
			await waitUntil.mock.calls[0][0];
			expect(refreshPopular).toHaveBeenCalledOnce();
			expect(warning).toHaveBeenCalledOnce();
		} finally {
			warning.mockRestore();
		}
	});
	it('accepts the scheduled secret and returns a failure status when ingestion fails', async () => {
		expect((await invoke('secret', 'secret')).status).toBe(200);
		expect(runIngestion).toHaveBeenCalledOnce();
		expect(waitUntil).not.toHaveBeenCalled();
		runIngestion.mockRejectedValueOnce(new Error('stale cursor'));
		expect((await invoke('secret', 'secret')).status).toBe(503);
	});
});
