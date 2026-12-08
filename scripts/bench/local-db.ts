/**
 * The LOCAL Wrangler D1 (`.wrangler/state`) with Watch's embedded Contrail,
 * for the benchmark scripts. Never touches the remote database: the platform
 * proxy has no remote bindings unless asked for them.
 */
import { getPlatformProxy } from 'wrangler';
import { runnerImport } from 'vite';

type ContrailModule = typeof import('./contrail-handler.ts');

/**
 * `direct`: a throwaway copy of the local D1 file opened with Node's SQLite.
 * Same engine and data, without the local Workers proxy's per-call overhead,
 * so timings show the query itself.
 */
export async function openLocal({ direct = false } = {}) {
	if (direct) return openDirect();
	const { env, dispose } = await getPlatformProxy<{ DB: D1Database }>({
		remoteBindings: false
	} as Parameters<typeof getPlatformProxy>[0]);
	const { module } = await runnerImport<ContrailModule>(
		new URL('./contrail-handler.ts', import.meta.url).pathname,
		{ configFile: false, logLevel: 'error' }
	);
	const contrail = module.createLocalContrail(env.DB);
	await contrail.init();
	return { db: env.DB, ...contrail, module, dispose };
}

async function openDirect() {
	const { copyFileSync, mkdtempSync, readdirSync, rmSync } = await import('node:fs');
	const { tmpdir } = await import('node:os');
	const path = await import('node:path');
	const { createSqliteDatabase } = await import('@atmo-dev/contrail/sqlite');
	const dir = '.wrangler/state/v3/d1/miniflare-D1DatabaseObject';
	const file = readdirSync(dir).find((name) => /^[0-9a-f]{64}\.sqlite$/.test(name));
	if (!file) throw new Error('No local D1 database; run the dev server or seed first');
	const copyDir = mkdtempSync(path.join(tmpdir(), 'watch-bench-'));
	for (const suffix of ['', '-wal', '-shm']) {
		try {
			copyFileSync(path.join(dir, file + suffix), path.join(copyDir, 'db.sqlite' + suffix));
		} catch {
			// no WAL to copy
		}
	}
	const db = createSqliteDatabase(path.join(copyDir, 'db.sqlite')) as unknown as D1Database;
	const { module } = await runnerImport<ContrailModule>(
		new URL('./contrail-handler.ts', import.meta.url).pathname,
		{ configFile: false, logLevel: 'error' }
	);
	const contrail = module.createLocalContrail(db);
	await contrail.init();
	return {
		db,
		...contrail,
		module,
		dispose: async () => rmSync(copyDir, { recursive: true, force: true })
	};
}
