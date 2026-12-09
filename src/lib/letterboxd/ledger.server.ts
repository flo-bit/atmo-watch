/**
 * Which records the Letterboxd import has written for each person (their
 * deterministic record keys). A later import compares it with what is on
 * their PDS: a key that was written and is gone now was removed by hand, so
 * it is not added again. Created on first use.
 */
export const LEDGER_SCHEMA = `CREATE TABLE IF NOT EXISTS letterboxd_import_keys (
	did TEXT NOT NULL,
	rkey TEXT NOT NULL,
	PRIMARY KEY (did, rkey)
) WITHOUT ROWID`;

/** D1 allows 100 bound parameters per statement. */
const ROWS_PER_STATEMENT = 45;

export type ImportLedger = {
	load(did: string): Promise<string[]>;
	/** Which of these record keys an import wrote for this person. */
	has(did: string, rkeys: string[]): Promise<Set<string>>;
	add(did: string, rkeys: string[]): Promise<void>;
};

export function d1Ledger(db: D1Database): ImportLedger {
	let ready: Promise<unknown> | undefined;
	const ensure = () => (ready ??= db.prepare(LEDGER_SCHEMA).run());
	return {
		async load(did) {
			await ensure();
			const result = await db
				.prepare('SELECT rkey FROM letterboxd_import_keys WHERE did = ?')
				.bind(did)
				.all<{ rkey: string }>();
			return result.results.map((row) => row.rkey);
		},
		async has(did, rkeys) {
			const unique = [...new Set(rkeys)];
			const found = new Set<string>();
			if (unique.length === 0) return found;
			await ensure();
			for (let index = 0; index < unique.length; index += ROWS_PER_STATEMENT) {
				const chunk = unique.slice(index, index + ROWS_PER_STATEMENT);
				const result = await db
					.prepare(
						`SELECT rkey FROM letterboxd_import_keys WHERE did = ? AND rkey IN (${chunk.map(() => '?').join(', ')})`
					)
					.bind(did, ...chunk)
					.all<{ rkey: string }>();
				for (const row of result.results) found.add(row.rkey);
			}
			return found;
		},
		async add(did, rkeys) {
			const unique = [...new Set(rkeys)];
			if (unique.length === 0) return;
			await ensure();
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
			await db.batch(statements);
		}
	};
}
