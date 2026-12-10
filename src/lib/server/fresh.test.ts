import { describe, expect, it, vi } from 'vitest';

const set = vi.hoisted(() => vi.fn());
const request = vi.hoisted(() => ({ active: true }));
vi.mock('$app/server', () => ({
	getRequestEvent: () => {
		if (!request.active) throw new Error('No request');
		return { cookies: { set } };
	}
}));
import { markViewerWrote, wroteRecently } from './fresh';

describe('reading past the shared caches after a write', () => {
	it('marks the writer for five minutes with an HTTP-only cookie', () => {
		markViewerWrote();
		expect(set).toHaveBeenCalledWith(
			'watch_wrote',
			'1',
			expect.objectContaining({ path: '/', maxAge: 300, httpOnly: true, sameSite: 'lax' })
		);
		const cookies = (value?: string) => ({ get: () => value }) as never;
		expect(wroteRecently(cookies('1'))).toBe(true);
		expect(wroteRecently(cookies())).toBe(false);
	});

	it('does nothing outside a request', () => {
		set.mockClear();
		request.active = false;
		markViewerWrote();
		expect(set).not.toHaveBeenCalled();
	});
});
