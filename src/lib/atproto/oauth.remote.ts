import { command, getRequestEvent } from '$app/server';
import * as v from 'valibot';
import { atproto, requestedLoginScope } from '$lib/atproto';

export const oauthLogin = command(
	v.object({
		handle: v.optional(v.pipe(v.string(), v.minLength(3))),
		signup: v.optional(v.boolean()),
		interact: v.optional(v.boolean()),
		returnTo: v.optional(v.string())
	}),
	({ interact, ...input }) =>
		atproto.api.startLogin({ ...input, scope: requestedLoginScope(interact) })
);

// Use a command so the browser always gets the current viewer, never cached query data.
export const currentViewer = command(() => getRequestEvent().locals.did);

export const oauthLogout = command(() => atproto.api.logout());
