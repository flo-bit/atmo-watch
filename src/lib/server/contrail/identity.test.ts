import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordsTableName, type ContrailConfig, type Database } from '@atmo-dev/contrail';

const mocks = vi.hoisted(() => ({ resolvePDS: vi.fn() }));
vi.mock('@atmo-dev/contrail', async (original) => ({
	...(await original<typeof import('@atmo-dev/contrail')>()),
	resolvePDS: mocks.resolvePDS
}));

import { ACCOUNT_CACHE_MS, clearAccountCache, resolveAccount } from './identity';

const DID = 'did:plc:alice';
const config = {
	collections: {},
	profiles: [{ collection: 'app.bsky.actor.profile', shortName: 'profile' }]
} as unknown as ContrailConfig;
let sqlite: DatabaseSync;
let db: Database;

const fetchMock = vi.fn<typeof fetch>();

function repoStatus(status: number, body: object) {
	fetchMock.mockImplementation(async () => Response.json(body, { status }));
}

beforeEach(() => {
	vi.clearAllMocks();
	clearAccountCache();
	vi.stubGlobal('fetch', fetchMock);
	repoStatus(200, { did: DID, active: true });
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

afterEach(() => {
	sqlite.close();
	vi.unstubAllGlobals();
});

describe('resolveAccount', () => {
	it('resolves a DID to its handle', async () => {
		mocks.resolvePDS.mockResolvedValue({
			did: DID,
			handle: 'alice.test',
			pds: 'https://pds.test'
		});
		expect(await resolveAccount(db, config, DID)).toEqual({ did: DID, handle: 'alice.test' });
		expect(String(fetchMock.mock.calls[0][0])).toBe(
			`https://pds.test/xrpc/com.atproto.sync.getRepoStatus?did=${encodeURIComponent(DID)}`
		);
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

	it('returns null for a DID that does not resolve, and remembers it for a while', async () => {
		vi.useFakeTimers();
		try {
			mocks.resolvePDS.mockResolvedValue(undefined);
			expect(await resolveAccount(db, config, 'did:plc:nobody')).toBeNull();
			expect(await resolveAccount(db, config, 'did:plc:nobody')).toBeNull();
			expect(mocks.resolvePDS).toHaveBeenCalledTimes(1);

			vi.advanceTimersByTime(ACCOUNT_CACHE_MS + 1);
			expect(await resolveAccount(db, config, 'did:plc:nobody')).toBeNull();
			expect(mocks.resolvePDS).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it('returns null for a handle that does not resolve, and remembers it', async () => {
		mocks.resolvePDS.mockResolvedValue(undefined);
		expect(await resolveAccount(db, config, 'nobody.test')).toBeNull();
		expect(await resolveAccount(db, config, 'Nobody.test')).toBeNull();
		expect(mocks.resolvePDS).toHaveBeenCalledTimes(1);
	});

	it('shows the DID instead of an invalid handle', async () => {
		mocks.resolvePDS.mockResolvedValue({
			did: DID,
			handle: 'handle.invalid',
			pds: 'https://pds.test'
		});
		expect(await resolveAccount(db, config, DID)).toEqual({ did: DID, handle: DID });
	});

	it.each([
		['deactivated', 200, { did: DID, active: false, status: 'deactivated' }],
		['taken down', 400, { error: 'RepoTakendown' }],
		['deleted', 400, { error: 'RepoNotFound' }]
	])('returns null for a %s account and remembers it', async (_, status, body) => {
		mocks.resolvePDS.mockResolvedValue({
			did: DID,
			handle: 'alice.test',
			pds: 'https://pds.test'
		});
		repoStatus(status, body);
		expect(await resolveAccount(db, config, DID)).toBeNull();
		expect(await resolveAccount(db, config, DID)).toBeNull();
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('keeps an account when its PDS cannot say', async () => {
		mocks.resolvePDS.mockResolvedValue({
			did: DID,
			handle: 'alice.test',
			pds: 'https://pds.test'
		});
		fetchMock.mockRejectedValue(new TypeError('fetch failed'));
		expect(await resolveAccount(db, config, DID)).toEqual({ did: DID, handle: 'alice.test' });
		repoStatus(502, {});
		clearAccountCache();
		expect(await resolveAccount(db, config, DID)).toEqual({ did: DID, handle: 'alice.test' });
	});

	it('checks an active account once per cache period', async () => {
		sqlite
			.prepare('INSERT INTO identities VALUES (?, ?, ?, ?)')
			.run(DID, 'alice.test', 'https://pds.test', Date.now());
		await resolveAccount(db, config, DID);
		expect(await resolveAccount(db, config, DID)).toEqual({ did: DID, handle: 'alice.test' });
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it.each(['app.bsky.actor.profile', 'social.popfeed.actor.profile'])(
		'does not expose a hidden %s via the identity fallback',
		async (collection) => {
			const profiles = [{ collection, shortName: 'profile' }];
			const uri = `at://${DID}/${collection}/self`;
			const resolve = () => resolveAccount(db, { ...config, profiles }, DID);
			sqlite
				.prepare("INSERT INTO moderation_hidden (subject, kind) VALUES (?, 'takedown')")
				.run(uri);
			expect(await resolve()).toBeNull();
			sqlite
				.prepare(
					`INSERT INTO ${recordsTableName('profile')} (uri, did, cid) VALUES (?, ?, 'current')`
				)
				.run(uri, DID);
			sqlite.exec("UPDATE moderation_hidden SET cid = 'current'");
			expect(await resolve()).toBeNull();
			expect(mocks.resolvePDS).not.toHaveBeenCalled();
			expect(fetchMock).not.toHaveBeenCalled();
			sqlite.exec("UPDATE moderation_hidden SET cid = 'old'");
			mocks.resolvePDS.mockResolvedValue({
				did: DID,
				handle: 'alice.test',
				pds: 'https://pds.test'
			});
			expect(await resolve()).toMatchObject({ did: DID });
		}
	);

	it('returns null for a hidden account', async () => {
		sqlite
			.prepare('INSERT INTO identities VALUES (?, ?, ?, ?)')
			.run(DID, 'alice.test', 'https://pds.test', Date.now());
		sqlite.prepare("INSERT INTO moderation_hidden (subject, kind) VALUES (?, 'takedown')").run(DID);
		expect(await resolveAccount(db, config, DID)).toBeNull();
	});
});
