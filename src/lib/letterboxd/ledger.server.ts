/** Existing deletion history. Never create an empty replacement on a serving request. */
export const LEDGER_SCHEMA = `CREATE TABLE IF NOT EXISTS letterboxd_import_keys (
	did TEXT NOT NULL,
	rkey TEXT NOT NULL,
	PRIMARY KEY (did, rkey)
) WITHOUT ROWID`;

// A legacy key suppresses re-creation but grants no permission to edit. Only
// successful applyWrites results can authorize a future correction.
export type Receipt = {
	rkey: string;
	collection: string | null;
	source: string | null;
	pendingHead: string | null;
	pendingId: string | null;
	cid: string | null;
};
type Key = { collection: string; rkey: string; source?: string; replaces?: string };
export type ImportLedger = ReturnType<typeof d1Ledger>;

/** D1 allows 100 bound parameters per statement. */
const ROWS_PER_STATEMENT = 45;

export function d1Ledger(db: D1Database) {
	function remember(did: string, rkeys: string[]) {
		const unique = [...new Set(rkeys)];
		const statements: D1PreparedStatement[] = [];
		for (let index = 0; index < unique.length; index += ROWS_PER_STATEMENT) {
			const chunk = unique.slice(index, index + ROWS_PER_STATEMENT);
			statements.push(
				db
					.prepare(
						`INSERT OR IGNORE INTO letterboxd_import_keys (did, rkey) VALUES ${chunk.map(() => '(?, ?)').join(', ')}`
					)
					.bind(...chunk.flatMap((rkey) => [did, rkey]))
			);
		}
		return statements;
	}
	// Read confirmed keys and unresolved attempts in one snapshot. An unresolved
	// attempt is not evidence that the owner deleted anything.
	async function load(did: string, keys?: string[], sources: string[] = []) {
		const where = keys ? ` AND rkey IN (${keys.map(() => '?').join(', ')})` : '';
		const aliases = sources.length
			? ` OR (did = ? AND source IN (${sources.map(() => '?').join(', ')}))`
			: '';
		const [known, receipts] = await db.batch<Receipt>([
			db
				.prepare(
					`SELECT rkey, NULL AS collection, NULL AS source, NULL AS pendingHead, NULL AS pendingId, NULL AS cid FROM letterboxd_import_keys WHERE did = ?${where}`
				)
				.bind(did, ...(keys ?? [])),
			db
				.prepare(
					`SELECT rkey, collection, source, pendingHead, pendingId, cid FROM letterboxd_import_receipts WHERE did = ?${where}${aliases}`
				)
				.bind(did, ...(keys ?? []), ...(sources.length ? [did, ...sources] : []))
		]);
		return new Map([...known.results, ...receipts.results].map((row) => [row.rkey, row]));
	}
	async function release(did: string, attempt: string) {
		await db
			.prepare(
				'DELETE FROM letterboxd_import_receipts WHERE did = ? AND pendingId = ? AND cid IS NULL'
			)
			.bind(did, attempt)
			.run();
	}
	return {
		load,
		release,
		async add(did: string, rkeys: string[]) {
			if (rkeys.length) await db.batch(remember(did, rkeys));
		},
		// An attempt owns its reservations exclusively. Only its explicit refusal
		// may release them. A lost response must not be retried as a fresh create.
		async reserve(did: string, head: string, creates: Key[]) {
			const attempt = crypto.randomUUID();
			if (!creates.length) return attempt;
			const results = await db.batch(
				creates.map(({ rkey, collection, source, replaces }) =>
					db
						.prepare(
							`INSERT OR IGNORE INTO letterboxd_import_receipts
					(did, rkey, collection, source, pendingHead, pendingId) SELECT ?, ?, ?, ?, ?, ?
					WHERE NOT EXISTS (SELECT 1 FROM letterboxd_import_keys WHERE did = ? AND rkey = ?)
					AND NOT EXISTS (SELECT 1 FROM letterboxd_import_receipts WHERE did = ? AND source = ? AND rkey != ?)`
						)
						.bind(
							did,
							rkey,
							collection,
							source ?? null,
							head,
							attempt,
							did,
							rkey,
							did,
							source ?? null,
							replaces ?? ''
						)
				)
			);
			if (results.some((result) => result.meta.changes !== 1)) {
				await release(did, attempt);
				throw new Error('Import history changed');
			}
			return attempt;
		},
		async confirm(
			did: string,
			attempt: string,
			saved: (Key & { cid: string; previous?: string })[]
		) {
			if (!saved.length) return;
			const results = await db.batch([
				...saved.map(({ collection, rkey, cid, previous }) =>
					db
						.prepare(
							`UPDATE letterboxd_import_receipts SET cid = ?, pendingHead = NULL, pendingId = NULL
						WHERE did = ? AND rkey = ? AND collection = ? AND ${previous ? 'cid' : 'pendingId'} = ?`
						)
						.bind(cid, did, rkey, collection, previous ?? attempt)
				),
				// Transfer the source to the new key; the old key remains a tombstone.
				...saved.flatMap(({ replaces, source }) =>
					replaces && source
						? [
								db
									.prepare(
										'UPDATE letterboxd_import_receipts SET source = NULL WHERE did = ? AND rkey = ? AND source = ?'
									)
									.bind(did, replaces, source)
							]
						: []
				),
				...remember(
					did,
					saved.map((row) => row.rkey)
				)
			]);
			if (results.slice(0, saved.length).some((result) => result.meta.changes !== 1))
				throw new Error('Import receipt changed');
		}
	};
}
