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
	pendingHead: string | null;
	cid: string | null;
};
type Key = { collection: string; rkey: string };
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
	// At most two keys per item (new and replaced) for a 25-item batch.
	async function load(did: string, keys?: string[]) {
		const where = keys ? ` AND k.rkey IN (${keys.map(() => '?').join(', ')})` : '';
		const result = await db
			.prepare(
				`SELECT k.rkey, r.collection, r.pendingHead, r.cid
			FROM letterboxd_import_keys k LEFT JOIN letterboxd_import_receipts r USING (did, rkey)
			WHERE k.did = ?${where}`
			)
			.bind(did, ...(keys ?? []))
			.all<Receipt>();
		return new Map(result.results.map((row) => [row.rkey, row]));
	}
	return {
		load,
		async add(did: string, rkeys: string[]) {
			if (rkeys.length) await db.batch(remember(did, rkeys));
		},
		// Reserve before the PDS call. A retry may only issue the create against
		// this exact repo head. If it landed and was deleted, the head changed.
		async reserve(did: string, head: string, creates: Key[]) {
			if (!creates.length) return;
			const keys = creates.map((write) => write.rkey);
			await db.batch([
				...creates.map(({ rkey, collection }) =>
					db
						.prepare(
							`INSERT OR IGNORE INTO letterboxd_import_receipts
					(did, rkey, collection, pendingHead) SELECT ?, ?, ?, ?
					WHERE NOT EXISTS (SELECT 1 FROM letterboxd_import_keys WHERE did = ? AND rkey = ?)`
						)
						.bind(did, rkey, collection, head, did, rkey)
				),
				...remember(did, keys)
			]);
			const rows = await load(did, keys);
			for (const { rkey, collection } of creates) {
				const row = rows.get(rkey);
				if (row?.pendingHead !== head || row.collection !== collection)
					throw new Error('Import history changed');
			}
		},
		async confirm(did: string, head: string, saved: (Key & { cid: string; previous?: string })[]) {
			if (!saved.length) return;
			const results = await db.batch(
				saved.map(({ collection, rkey, cid, previous }) =>
					db
						.prepare(
							`UPDATE letterboxd_import_receipts SET cid = ?, pendingHead = NULL
					WHERE did = ? AND rkey = ? AND collection = ? AND ${previous ? 'cid' : 'pendingHead'} = ?`
						)
						.bind(cid, did, rkey, collection, previous ?? head)
				)
			);
			if (results.some((result) => result.meta.changes !== 1))
				throw new Error('Import receipt changed');
		}
	};
}
