import { getRequestEvent } from '$app/server';
import { createEmbeddedClient } from '$lib/server/contrail/client';
import { ensureInit, resolveAccountIdentity } from '$lib/server/contrail/runtime';
import type { Database } from '@atmo-dev/contrail';

// Resolve the binding for each request; never capture build-time env or fall
// back to the retired API when local storage is unavailable.
function binding() {
	const db = getRequestEvent().platform?.env.DB;
	if (!db) throw new Error('Contrail requires the Cloudflare DB binding');
	return db;
}

export const contrail = createEmbeddedClient(binding);

/** App-only projection queries use the same initialized database as XRPC. */
export async function getProjection() {
	const db = binding();
	const { config } = await ensureInit(db);
	return { db: db as unknown as Database, config };
}

/** Handle and DID for an account without a profile record; `null` when it does not resolve. */
export function resolveAccount(actor: string) {
	return resolveAccountIdentity(binding(), actor);
}
