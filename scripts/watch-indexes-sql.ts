#!/usr/bin/env node
/**
 * Prints the SQL that creates Watch's own D1 indexes (`src/lib/server/contrail/indexes.ts`),
 * for creating them on a database ahead of a deploy. Read-only: prints, never connects.
 *
 *   node scripts/watch-indexes-sql.ts > /tmp/watch-indexes.sql
 */
import { runnerImport } from 'vite';

type IndexesModule = typeof import('../src/lib/server/contrail/indexes.ts');

const { module } = await runnerImport<IndexesModule>(
	new URL('../src/lib/server/contrail/indexes.ts', import.meta.url).pathname,
	{ configFile: false, logLevel: 'error' }
);
// The SQLite dialect needs no database; Contrail reads `db.dialect` only.
const db = {} as Parameters<IndexesModule['watchIndexStatements']>[0];
for (const statement of module.watchIndexStatements(db)) {
	console.log(`${statement.replace(/\s+/g, ' ').replace('( ', '(')};`);
}
console.log('PRAGMA optimize;');
// The version key is left alone on purpose. A Worker of another index version
// that found the new key would drop the indexes it does not know; the new
// Worker finds every index present and records its version itself.
