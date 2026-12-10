import type { Cookies } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { getRequestEvent } from '$app/server';

const COOKIE = 'watch_wrote';
/** Covers the shared caches: one minute for community data, five for a title's presence. */
const FRESH_SECONDS = 5 * 60;

/**
 * Signed-in pages read community data (reviews, ratings, videos) from the same
 * shared caches as everyone, so others' new posts can take a minute to show.
 * Someone who just wrote something should see it at once: after a write
 * reaches the AppView, their pages skip those caches for a few minutes.
 */
export function markViewerWrote() {
	try {
		getRequestEvent().cookies.set(COOKIE, '1', {
			path: '/',
			maxAge: FRESH_SECONDS,
			httpOnly: true,
			sameSite: 'lax',
			secure: !dev
		});
	} catch {
		// Outside a request (tests, scripts), or too late to set a cookie: never
		// fail a write over it.
	}
}

/** The viewer wrote something in the last few minutes: read past the shared caches. */
export function wroteRecently(cookies: Cookies) {
	return cookies.get(COOKIE) === '1';
}
