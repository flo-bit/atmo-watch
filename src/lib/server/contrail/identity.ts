import {
	hiddenProfileUris,
	isAccountHidden,
	resolveActor,
	resolvePDS,
	type ContrailConfig,
	type Database
} from '@atmo-dev/contrail';
import type { Did } from '@atcute/lexicons';

const FRESH_MS = 24 * 60 * 60 * 1000;

type IdentityRow = { handle: string | null; pds: string | null; resolved_at: number };

/**
 * The DID and handle of an account without a profile record. `null` when the
 * handle or DID does not resolve to an account with a PDS, or moderation hides it.
 * Unknown DIDs are not cached, so a mistyped URL leaves nothing behind.
 */
export async function resolveAccount(db: Database, config: ContrailConfig, actor: string) {
	const did = (await resolveActor(db, actor, config)) as Did | null;
	if (!did) return null;
	if (await isAccountHidden(db, did)) return null;
	if ((await hiddenProfileUris(db, config, [did])).size > 0) return null;

	const cached = await db
		.prepare('SELECT handle, pds, resolved_at FROM identities WHERE did = ?')
		.bind(did)
		.first<IdentityRow>();
	if (cached?.pds && cached.handle && Date.now() - cached.resolved_at < FRESH_MS) {
		return { did, handle: cached.handle };
	}

	const resolved = await resolvePDS(did, config);
	if (!resolved?.pds) return null;
	return { did, handle: resolved.handle ?? cached?.handle ?? did };
}
