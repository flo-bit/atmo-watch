import {
	hiddenSubjects,
	normalizeProfileConfig,
	recordsTableName,
	visibleRecordSql,
	resolveActor,
	resolvePDS,
	type ContrailConfig,
	type Database
} from '@atmo-dev/contrail';
import type { Did } from '@atcute/lexicons';
import { accountHandle } from '@atmo-dev/kit/watch-data';

const FRESH_MS = 24 * 60 * 60 * 1000;
/** How long this isolate remembers whether a handle or DID resolves to an active account. */
export const ACCOUNT_CACHE_MS = 5 * 60 * 1000;
const MISSING_MAX = 1000;
const STATUS_TIMEOUT_MS = 3000;

type IdentityRow = { handle: string | null; pds: string | null; resolved_at: number };

// Per isolate: enough to stop a crawler or a refresh loop from resolving the same
// unknown account on every request, without writing anything to the database.
const missing = new Map<string, number>();
const active = new Map<string, number>();

function cacheKey(actor: string) {
	return actor.startsWith('did:') ? actor : actor.toLowerCase();
}

function isKnownMissing(actor: string) {
	const key = cacheKey(actor);
	const at = missing.get(key);
	if (at === undefined) return false;
	if (Date.now() - at < ACCOUNT_CACHE_MS) return true;
	missing.delete(key);
	return false;
}

function rememberMissing(...actors: string[]) {
	for (const actor of actors) {
		const key = cacheKey(actor);
		missing.delete(key);
		if (missing.size >= MISSING_MAX) {
			const oldest = missing.keys().next().value;
			if (oldest !== undefined) missing.delete(oldest);
		}
		missing.set(key, Date.now());
	}
}

/** Forgets every remembered lookup (tests). */
export function clearAccountCache() {
	missing.clear();
	active.clear();
}

/**
 * Whether the PDS still hosts an active repo for the DID. Deactivated, taken down
 * or deleted accounts are not; an unreachable PDS counts as active, so a flaky
 * server never hides a real account.
 */
async function isRepoActive(pds: string, did: Did) {
	const checkedAt = active.get(did);
	if (checkedAt !== undefined && Date.now() - checkedAt < ACCOUNT_CACHE_MS) return true;
	if (await fetchRepoActive(pds, did)) {
		if (active.size >= MISSING_MAX) active.delete(active.keys().next().value!);
		active.set(did, Date.now());
		return true;
	}
	active.delete(did);
	return false;
}

async function fetchRepoActive(pds: string, did: Did) {
	const url = new URL('/xrpc/com.atproto.sync.getRepoStatus', pds);
	url.searchParams.set('did', did);
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(STATUS_TIMEOUT_MS) });
		if (response.ok) {
			const body = (await response.json()) as { active?: unknown };
			return body.active !== false;
		}
		if (response.status === 400) {
			const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
			return !['RepoNotFound', 'RepoTakendown', 'RepoDeactivated', 'RepoSuspended'].includes(
				String(body?.error)
			);
		}
		return true;
	} catch {
		return true;
	}
}

/**
 * The DID and handle of an account without a profile record. `null` when the
 * handle or DID does not resolve to an active account with a PDS, or moderation
 * hides it. Failed lookups are remembered in memory for a few minutes, not stored,
 * so a mistyped URL leaves nothing behind.
 */
export async function resolveAccount(db: Database, config: ContrailConfig, actor: string) {
	if (isKnownMissing(actor)) return null;

	const did = (await resolveActor(db, actor, config)) as Did | null;
	if (!did) {
		rememberMissing(actor);
		return null;
	}
	// A URI takedown applies even if the profile isn't indexed. CID-specific
	// actions apply only to the current revision, in either profile collection.
	const profiles = (config.profiles ?? []).map(normalizeProfileConfig).map((profile) => ({
		uri: `at://${did}/${profile.collection}/${profile.rkey ?? 'self'}`,
		table: recordsTableName(profile.shortName ?? profile.collection)
	}));
	const hidden = await hiddenSubjects(db, [did, ...profiles.map(({ uri }) => uri)]);
	if (hidden.size) return null;
	for (const { uri, table } of profiles) {
		const hiddenRevision = await db
			.prepare(`SELECT uri FROM ${table} p WHERE uri = ? AND NOT (${visibleRecordSql('p')})`)
			.bind(uri)
			.first();
		if (hiddenRevision) return null;
	}
	if (did !== actor && isKnownMissing(did)) return null;

	const cached = await db
		.prepare('SELECT handle, pds, resolved_at FROM identities WHERE did = ?')
		.bind(did)
		.first<IdentityRow>();
	let pds = cached?.pds ?? null;
	let handle = cached?.handle ?? null;
	if (!pds || !handle || Date.now() - (cached?.resolved_at ?? 0) >= FRESH_MS) {
		const resolved = await resolvePDS(did, config);
		pds = resolved?.pds ?? null;
		handle = resolved?.handle ?? handle;
	}

	if (!pds || !(await isRepoActive(pds, did))) {
		rememberMissing(actor, did);
		return null;
	}
	return { did, handle: accountHandle(handle, did) };
}
