import { getRequestEvent } from '$app/server';
import { createEmbeddedClient } from '$lib/server/contrail/client';
import { resolveAccountIdentity } from '$lib/server/contrail/runtime';

// Resolve the binding for each request; never capture build-time env or fall
// back to the retired API when local storage is unavailable.
export const contrail = createEmbeddedClient(() => {
	const db = getRequestEvent().platform?.env.DB;
	if (!db) throw new Error('Contrail requires the Cloudflare DB binding');
	return db;
});

/** Handle and DID for an account without a profile record; `null` when it does not resolve. */
export function resolveAccount(actor: string) {
	const db = getRequestEvent().platform?.env.DB;
	if (!db) throw new Error('Contrail requires the Cloudflare DB binding');
	return resolveAccountIdentity(db, actor);
}
