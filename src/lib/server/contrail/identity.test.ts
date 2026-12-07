import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordsTableName, type ContrailConfig, type Database } from '@atmo-dev/contrail';

const mocks = vi.hoisted(() => ({ resolvePDS: vi.fn() }));
vi.mock('@atmo-dev/contrail', async (original) => ({
	...(await original<typeof import('@atmo-dev/contrail')>()),
	resolvePDS: mocks.resolvePDS
}));

import { resolveAccount } from './identity';

const DID = 'did:plc:alice';
const config = {
	collections: {},
	profiles: [{ collection: 'app.bsky.actor.profile', shortName: 'profile' }]
} as unknown as ContrailConfig;
let sqlite: DatabaseSync;
let db: Database;

beforeEach(() => {
	vi.clearAllMocks();
	sqlite = new DatabaseSync(':memory:');
	const statement = (sql: string, bindings: unknown[]): unknown => ({
		bind: (...more: unknown[]) => statement(sql, [...bindings, ...more]),
		all: async () => ({ results: sqlite.prepare(sql).all(...(bindings as string[])) }),
		first: async () => sqlite.prepare(sql).get(...(bindings as string[])) ?? null,
		run: async () => sqlite.prepare(sql).run(...(bindings as string[]))
	});
	db = {
		prepare: (sql: string) => statement(sql, []),
		batch: async (statements: { run: () => Promise<unknown> }[]) =>
			Promise.all(statements.map((s) => s.run()))
	} as unknown as Database;
	sqlite.exec(
		`CREATE TABLE identities (did TEXT PRIMARY KEY, handle TEXT, pds TEXT, resolved_at INTEGER)`
	);
	sqlite.exec(`CREATE TABLE moderation_hidden (
		subject TEXT NOT NULL, kind TEXT NOT NULL, cid TEXT NOT NULL DEFAULT '',
		starts_at INTEGER, exp INTEGER)`);
	sqlite.exec(`CREATE TABLE ${recordsTableName('profile')} (
		uri TEXT PRIMARY KEY, did TEXT NOT NULL, rkey TEXT, cid TEXT, record TEXT,
		time_us INTEGER, indexed_at INTEGER)`);
});

afterEach(() => sqlite.close());

describe('resolveAccount', () => {
	it('resolves a DID to its handle', async () => {
		mocks.resolvePDS.mockResolvedValue({
			did: DID,
			handle: 'alice.test',
			pds: 'https://pds.test'
		});
		expect(await resolveAccount(db, config, DID)).toEqual({ did: DID, handle: 'alice.test' });
	});

	it('uses a fresh cached identity without the network', async () => {
		sqlite
			.prepare('INSERT INTO identities VALUES (?, ?, ?, ?)')
			.run(DID, 'alice.test', 'https://pds.test', Date.now());
		expect(await resolveAccount(db, config, 'alice.test')).toEqual({
			did: DID,
			handle: 'alice.test'
		});
		expect(mocks.resolvePDS).not.toHaveBeenCalled();
	});

	it('returns null for a DID that does not resolve', async () => {
		mocks.resolvePDS.mockResolvedValue(undefined);
		expect(await resolveAccount(db, config, 'did:plc:nobody')).toBeNull();
	});

	it('returns null for a handle that does not resolve', async () => {
		mocks.resolvePDS.mockResolvedValue(undefined);
		expect(await resolveAccount(db, config, 'nobody.test')).toBeNull();
	});

	it('returns null for a hidden account', async () => {
		sqlite
			.prepare('INSERT INTO identities VALUES (?, ?, ?, ?)')
			.run(DID, 'alice.test', 'https://pds.test', Date.now());
		sqlite.prepare("INSERT INTO moderation_hidden (subject, kind) VALUES (?, 'takedown')").run(DID);
		expect(await resolveAccount(db, config, DID)).toBeNull();
	});
});
