import { afterEach, describe, expect, it, vi } from 'vitest';

const request = vi.hoisted(() => ({ locals: {} as object | null }));
vi.mock('$app/server', () => ({
	getRequestEvent: () => {
		if (!request.locals) throw new Error('No request');
		return { locals: request.locals };
	}
}));
import { recordTiming, serverTimingHeader, timed } from './timing';

afterEach(() => {
	request.locals = {};
	vi.restoreAllMocks();
});

describe('Server-Timing', () => {
	it('adds up steps with the same name and appends the total', async () => {
		const locals = (request.locals = {});
		recordTiming('db.review.listRecords', 10);
		recordTiming('db.review.listRecords', 5.55);
		expect(await timed('tmdb', () => 'done')).toBe('done');
		const header = serverTimingHeader(locals, 42);
		expect(header).toMatch(
			/^db\.review\.listRecords;dur=15\.6;desc="x2", tmdb;dur=\d+\.\d, total;dur=42\.0$/
		);
	});

	it('records failed steps too', async () => {
		const locals = (request.locals = {});
		await expect(timed('community', () => Promise.reject(new Error('down')))).rejects.toThrow(
			'down'
		);
		expect(serverTimingHeader(locals)).toMatch(/^community;dur=/);
	});

	it('logs slow steps that end after the header was sent', () => {
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		const locals = (request.locals = {});
		serverTimingHeader(locals);
		recordTiming('follows', 50);
		recordTiming('follows', 3_200);
		expect(log).toHaveBeenCalledExactlyOnceWith('[timing] follows 3200 ms (streamed)');
	});

	it('does nothing outside a request', async () => {
		request.locals = null;
		expect(await timed('tmdb', () => 1)).toBe(1);
	});
});
