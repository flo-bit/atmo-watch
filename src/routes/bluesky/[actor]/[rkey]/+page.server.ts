import { error } from '@sveltejs/kit';
import { publisher } from '$lib/server/mentions';
import { conversation } from '$lib/server/bluesky';
import { getMediaHeader } from '$lib/tmdb.server';
import type { PageServerLoad } from './$types';
export const load: PageServerLoad = async ({ locals, platform, params, setHeaders }) => {
	setHeaders({ 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex, nofollow' });
	const did = publisher(),
		db = platform?.env.DB;
	if (!db || !did) error(404);
	const uri = `at://${params.actor}/app.bsky.feed.post/${params.rkey}`;
	const thread = await conversation({ db, locals, did }, uri).catch(() =>
		error(503, 'Conversation unavailable.')
	);
	if (!thread) error(404, 'Post unavailable.');
	const header =
		thread === 'permission'
			? null
			: await getMediaHeader(thread.review.media.tmdbId, 'movie').catch(() => null);
	return {
		thread,
		uri,
		viewer: locals.did,
		artwork: header
			? { title: header.item.title, backdrop: header.item.backdrop, logo: header.logo }
			: null
	};
};
