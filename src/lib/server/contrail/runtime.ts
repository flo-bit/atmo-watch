import { Contrail } from '@atmo-dev/contrail';
import { getRequestEvent } from '$app/server';
import { createHandler } from '@atmo-dev/contrail/server';
import { config } from '$lib/contrail.config';
import { lexicons } from '../../../../lexicons/generated';
import type { Database } from '@atmo-dev/contrail';
import { resolveAccount } from './identity';
import { applyWatchIndexes } from './indexes';
import { withOwnListItems } from './list-owner';

// Bind lazily: D1 is unavailable during build/prerender. Cache by binding.
const instances = new WeakMap<
	D1Database,
	{
		contrail: Contrail;
		handle: ReturnType<typeof createHandler>;
		/** Set once an init has finished. Never a promise shared across requests: see ensureInit. */
		ready?: true;
		/** Inits in progress, one per request (keyed by its `locals`). */
		pending: WeakMap<object, Promise<void>>;
	}
>();

function instance(db: D1Database) {
	let state = instances.get(db);
	if (!state) {
		const contrail = new Contrail({ ...config, lexicons });
		state = { contrail, handle: createHandler(contrail, { lexicons }), pending: new WeakMap() };
		instances.set(db, state);
	}
	return state;
}

function currentRequest() {
	try {
		return getRequestEvent();
	} catch {
		// Outside a request (tests, scripts).
		return undefined;
	}
}

/**
 * Every request runs its own init until one has finished in this isolate.
 * They must not wait on one shared promise: on Workers a promise belongs to
 * the request that made it, and when that request ends first the others fail
 * with "This promise was created by a request that has since ended" (as seen
 * on RSVP, which used the same pattern). Calls within one request share their
 * init, so a cold isolate's first page does not run one per query. An init
 * against an up-to-date schema is a few reads; failed inits run again.
 */
export async function ensureInit(db: D1Database): Promise<Contrail> {
	const state = instance(db);
	if (state.ready) return state.contrail;
	const request = currentRequest();
	let init = request && state.pending.get(request.locals);
	if (!init) {
		init = state.contrail
			.init(db, { deferModerationPolicyJob: true })
			.then(() => applyWatchIndexes(db as unknown as Database));
		if (request) {
			state.pending.set(request.locals, init);
			// Contrail keeps the init promise for its own entry points (ingest,
			// backfill); let it settle even when this request is over first.
			request.platform?.context?.waitUntil(init.catch(() => {}));
			init.catch(() => state.pending.delete(request.locals));
		}
	}
	await init;
	state.ready = true;
	return state.contrail;
}

export async function handleContrailRequest(request: Request, db: D1Database): Promise<Response> {
	await ensureInit(db);
	const { handle } = instance(db);
	return withOwnListItems(request, db as unknown as Database, (request) => handle(request, db));
}

/** Handle and DID for an account without a profile record; `null` when it does not resolve. */
export async function resolveAccountIdentity(db: D1Database, actor: string) {
	const contrail = await ensureInit(db);
	return resolveAccount(db as unknown as Database, contrail.config, actor);
}
