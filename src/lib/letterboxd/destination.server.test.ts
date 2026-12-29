import { expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	locals: { did: 'did:plc:b', client: {} },
	write: vi.fn(async () => ({})),
	load: vi.fn(),
	match: vi.fn()
}));
vi.mock('$app/server', () => ({
	command: (schema: object, run?: object) =>
		Object.assign(run ?? schema, { __: { type: 'command' } }),
	getRequestEvent: () => ({ locals: mocks.locals })
}));
vi.mock('./import.server', () => ({
	loadExistingState: mocks.load,
	matchFilms: mocks.match,
	writeImportBatch: mocks.write
}));
import { importLetterboxdBatch, loadImportState, matchLetterboxdFilms } from './import.remote';

it('rejects a switched account before preview, matching or batch I/O', async () => {
	const expectedDid = 'did:plc:a';
	for (const result of [
		() => loadImportState({ expectedDid }),
		() => matchLetterboxdFilms({ expectedDid, films: [] }),
		() => importLetterboxdBatch({ expectedDid, head: 'head', items: [] })
	])
		await expect(result()).rejects.toMatchObject({ status: 409 });
	for (const fn of [mocks.write, mocks.load, mocks.match]) expect(fn).not.toHaveBeenCalled();
});
