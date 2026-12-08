import { command, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import type { Database } from '@atmo-dev/contrail';
import * as v from 'valibot';
import { ensureInit } from '$lib/server/contrail/runtime';
import { loadPosterStates, MAX_POSTER_STATES } from '$lib/server/poster-states';

const mediaSchema = v.object({
	creativeWorkType: v.picklist(['movie', 'tv_show']),
	tmdbId: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(2_147_483_647))
});

/**
 * The viewer's watched/liked/watchlist state for the posters on a page, in
 * one request. A command (POST), so the per-viewer answer is never cached.
 */
export const loadPosterStatesFor = command(
	v.pipe(v.array(mediaSchema), v.maxLength(MAX_POSTER_STATES)),
	async (media) => {
		const { locals, platform } = getRequestEvent();
		if (!locals.did) error(401, 'Log in first');
		const db = platform?.env.DB;
		if (!db) error(503, 'Storage is unavailable');
		await ensureInit(db);
		return loadPosterStates(db as unknown as Database, locals.did, media);
	}
);
