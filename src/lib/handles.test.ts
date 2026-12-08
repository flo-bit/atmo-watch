import { describe, expect, it } from 'vitest';
import { accountHandle, handleLabel } from './handles';

const did = 'did:plc:abcdefghijklmnopqrstuvwx';

describe('accountHandle', () => {
	it('keeps a working handle and falls back to the DID', () => {
		expect(accountHandle('alice.test', did)).toBe('alice.test');
		expect(accountHandle('@alice.test', did)).toBe('alice.test');
		expect(accountHandle('handle.invalid', did)).toBe(did);
		expect(accountHandle(undefined, did)).toBe(did);
		expect(accountHandle('', did)).toBe(did);
	});
});

describe('handleLabel', () => {
	it('prefixes handles and shortens DIDs', () => {
		expect(handleLabel('alice.test')).toBe('@alice.test');
		expect(handleLabel(did)).toBe('did:plc:abcdefgh…');
		expect(handleLabel('did:web:example.com')).toBe('did:web:example.com');
	});
});
