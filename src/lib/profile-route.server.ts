import type { Did } from '@atcute/lexicons';
import { isActorIdentifier } from '@atcute/lexicons/syntax';
import { error } from '@sveltejs/kit';
import { getRequestEvent } from '$app/server';
import { getCachedActorProfile, type ActorProfile } from '$lib/profiles.server';
import { wroteRecently } from '$lib/server/fresh';
import { timed } from '$lib/server/timing';

export function parseActor(value: string) {
	if (isActorIdentifier(value)) return value;

	try {
		const decoded = decodeURIComponent(value);
		return isActorIdentifier(decoded) ? decoded : undefined;
	} catch {
		return undefined;
	}
}

const lookups = new WeakMap<object, Map<string, Promise<ActorProfile>>>();

/**
 * The profile a `/profile/[actor]` page shows; 404 when there is none. The
 * layout and the pages share one lookup per request, so pages need no
 * `parent()`: that would also run the root layout's loader (the viewer's
 * avatar) on every navigation, and wait for it.
 */
export function loadProfileRoute(actorParam: string): Promise<ActorProfile> {
	const { cookies, locals } = getRequestEvent();
	let perRequest = lookups.get(locals);
	if (!perRequest) lookups.set(locals, (perRequest = new Map()));
	let lookup = perRequest.get(actorParam);
	if (!lookup) {
		lookup = lookupProfile(actorParam, Boolean(locals.did) && wroteRecently(cookies));
		perRequest.set(actorParam, lookup);
	}
	return lookup;
}

async function lookupProfile(actorParam: string, fresh: boolean) {
	const actor = parseActor(actorParam);
	if (!actor) error(404, 'Profile not found');

	const profile = await timed('profile', () => getCachedActorProfile(actor, fresh)).catch(
		(cause) => {
			console.error('Could not load profile from Contrail', cause);
			error(502, 'Could not load profile');
		}
	);
	if (!profile) error(404, 'Profile not found');
	return profile;
}

/**
 * The profile's DID. Links name profiles by DID, so the page's own queries
 * usually start without waiting for the lookup (which still decides 404s).
 */
export async function profileRouteDid(actorParam: string): Promise<Did> {
	const actor = parseActor(actorParam);
	if (actor?.startsWith('did:')) return actor as Did;
	return (await loadProfileRoute(actorParam)).did;
}
