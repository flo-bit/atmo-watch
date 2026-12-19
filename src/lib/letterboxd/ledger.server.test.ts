import { describe, expect, it } from 'vitest';
import { history } from './testing';

describe('import ledger', () => {
	it('remembers legacy keys per person without authorizing edits', async () => {
		const ledger = history();
		expect(await ledger.load('did:plc:a')).toEqual(new Map());
		const keys = Array.from({ length: 120 }, (_, index) => `3k${String(index).padStart(11, 'a')}`);
		await ledger.add('did:plc:a', keys);
		await ledger.add('did:plc:a', keys.slice(0, 3));
		await ledger.add('did:plc:b', ['3kother']);
		expect([...(await ledger.load('did:plc:a')).keys()].sort()).toEqual([...keys].sort());
		expect([...(await ledger.load('did:plc:b')).keys()]).toEqual(['3kother']);
		expect(
			[...(await ledger.load('did:plc:a', [keys[5], '3kother', keys[99]])).keys()].sort()
		).toEqual([keys[5], keys[99]].sort());
		await expect(
			ledger.reserve('did:plc:a', 'head', [{ collection: 'review', rkey: keys[5] }])
		).rejects.toThrow();
	});

	it('rejects attempts to rebind a pending receipt or overwrite a confirmed revision', async () => {
		const ledger = history();
		const key = { collection: 'review', rkey: 'k' };
		const id = await ledger.reserve('a', 'head', [key]);
		await expect(ledger.reserve('a', 'other', [key])).rejects.toThrow();
		await expect(ledger.reserve('a', 'head', [{ ...key, collection: 'item' }])).rejects.toThrow();
		await ledger.confirm('a', id, [{ ...key, cid: 'v1' }]);
		await expect(ledger.confirm('a', 'head', [{ ...key, cid: 'v2' }])).rejects.toThrow();
		expect((await ledger.load('a')).get('k')).toMatchObject({
			...key,
			cid: 'v1',
			pendingHead: null,
			pendingId: null
		});
	});
});
