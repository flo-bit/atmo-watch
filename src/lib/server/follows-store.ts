import type { Did } from '@atcute/lexicons';

/**
 * The accounts each signed-in viewer follows, as last read from their PDS.
 * Reading them takes a request per 100 follows (seconds for large accounts),
 * and an isolate's memory rarely outlives a few navigations, so they are kept
 * here. Created on first write (once per isolate).
 */
export const FOLLOWS_SCHEMA = `CREATE TABLE IF NOT EXISTS watch_follows (
	did TEXT PRIMARY KEY,
	follows TEXT NOT NULL,
	fetched_at INTEGER NOT NULL
)`;

export type StoredFollows = { dids: Did[]; fetchedAt: number };

export type FollowsStore = {
	read(viewer: Did): Promise<StoredFollows | null>;
	write(viewer: Did, follows: StoredFollows): Promise<void>;
};

/** Databases this isolate has made sure have the table. Flags, not shared promises. */
const tableReady = new WeakSet<D1Database>();

export function d1FollowsStore(db: D1Database): FollowsStore {
	return {
		async read(viewer) {
			let row: { follows: string; fetched_at: number } | null;
			try {
				row = await db
					.prepare('SELECT follows, fetched_at FROM watch_follows WHERE did = ?')
					.bind(viewer)
					.first();
			} catch (cause) {
				// Nobody has been stored yet.
				if (String(cause).includes('no such table')) return null;
				throw cause;
			}
			if (!row) return null;
			const dids = JSON.parse(row.follows) as unknown;
			return Array.isArray(dids) ? { dids: dids as Did[], fetchedAt: row.fetched_at } : null;
		},
		async write(viewer, { dids, fetchedAt }) {
			if (!tableReady.has(db)) {
				await db.prepare(FOLLOWS_SCHEMA).run();
				tableReady.add(db);
			}
			await db
				.prepare(
					`INSERT INTO watch_follows (did, follows, fetched_at) VALUES (?, ?, ?)
						 ON CONFLICT (did) DO UPDATE SET follows = excluded.follows, fetched_at = excluded.fetched_at
						 WHERE excluded.fetched_at > watch_follows.fetched_at`
				)
				.bind(viewer, JSON.stringify(dids), fetchedAt)
				.run();
		}
	};
}
