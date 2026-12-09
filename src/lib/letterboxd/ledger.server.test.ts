import { describe, expect, it } from 'vitest';
import { testDb } from '$lib/server/og/testing';
import { d1Ledger } from './ledger.server';

describe('import ledger', () => {
	it('remembers record keys per person, creating its table on first use', async () => {
		const { db } = testDb({ schema: false });
		const ledger = d1Ledger(db);
		expect(await ledger.load('did:plc:a')).toEqual([]);
		const keys = Array.from({ length: 120 }, (_, index) => `3k${String(index).padStart(11, 'a')}`);
		await ledger.add('did:plc:a', keys);
		await ledger.add('did:plc:a', keys.slice(0, 3)); // again: no duplicates
		await ledger.add('did:plc:b', ['3kother']);
		expect((await ledger.load('did:plc:a')).sort()).toEqual([...keys].sort());
		expect(await ledger.load('did:plc:b')).toEqual(['3kother']);
		expect(await ledger.has('did:plc:a', [keys[5], '3kother', keys[99]])).toEqual(
			new Set([keys[5], keys[99]])
		);
	});
});
