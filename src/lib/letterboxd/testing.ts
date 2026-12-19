import { readFileSync } from 'node:fs';
import { testDb } from '$lib/server/og/testing';
import { d1Ledger, LEDGER_SCHEMA } from './ledger.server';

export const head = 'bafyreia' + 'a'.repeat(51);
export const next = 'bafyreia' + 'b'.repeat(51);
export const revision = 'bafyreia' + 'c'.repeat(51);

export function history() {
	const { db, sqlite } = testDb({ schema: false });
	sqlite.exec(LEDGER_SCHEMA);
	sqlite.exec(readFileSync('scripts/letterboxd/receipts.sql', 'utf8'));
	return d1Ledger(db);
}
