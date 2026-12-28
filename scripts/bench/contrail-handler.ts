/** Loaded through Vite's module runner (the config imports extensionless TS). */
import { Contrail } from '@atmo-dev/contrail';
import { createHandler } from '@atmo-dev/contrail/server';
import { config } from '../../src/lib/contrail.config';
import {
	applyWatchIndexes,
	dropWatchIndexes,
	watchIndexStatements
} from '../../src/lib/server/contrail/indexes';
import type { Database } from '@atmo-dev/contrail';
import { lexicons } from '../../lexicons/generated';

export { config, watchIndexStatements };

export function createLocalContrail(db: D1Database) {
	const contrail = new Contrail({ ...config, lexicons });
	const handle = createHandler(contrail, { lexicons });
	return {
		contrail,
		init: async () => {
			await contrail.init(db);
			// BENCH_NO_INDEXES=1 measures the baseline without Watch's indexes.
			// Otherwise rebuild them, so the run measures the current index set.
			await dropWatchIndexes(db as unknown as Database);
			if (process.env.BENCH_NO_INDEXES !== '1') await applyWatchIndexes(db as unknown as Database);
		},
		/** One XRPC call, in-process, as the app makes it. */
		xrpc: async (method: string, params: Record<string, string | string[] | number>) => {
			const url = new URL(`https://atmo.watch/xrpc/${method}`);
			for (const [key, value] of Object.entries(params)) {
				for (const item of Array.isArray(value) ? value : [value]) {
					url.searchParams.append(key, String(item));
				}
			}
			const response = await handle(new Request(url), db);
			if (!response.ok) throw new Error(`${method}: ${response.status} ${await response.text()}`);
			return response.json();
		}
	};
}
