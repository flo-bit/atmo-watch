import { expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	env: { DB: {}, LETTERBOXD_IMPORTS_ENABLED: undefined as string | undefined },
	ledger: vi.fn(),
	write: vi.fn()
}));
vi.mock('$app/server', () => ({
	command: (schema: object, run?: object) =>
		Object.assign(run ?? schema, { __: { type: 'command' } }),
	getRequestEvent: () => ({
		locals: { did: 'did:plc:a', client: {} },
		platform: { env: mocks.env }
	})
}));
vi.mock('./ledger.server', () => ({ d1Ledger: mocks.ledger }));
vi.mock('./import.server', () => ({ writeImportBatch: mocks.write }));
import { importLetterboxdBatch, rememberImported } from './import.remote';

it.each([undefined, 'false', '1'])('pauses both write commands for setting %s', async (value) => {
	mocks.env.LETTERBOXD_IMPORTS_ENABLED = value;
	// Both old and new command bodies must stop before inspecting the payload.
	for (const command of [importLetterboxdBatch, rememberImported]) {
		await expect(command([] as never)).rejects.toMatchObject({ status: 503 });
	}
	expect(mocks.ledger).not.toHaveBeenCalled();
	expect(mocks.write).not.toHaveBeenCalled();
});
