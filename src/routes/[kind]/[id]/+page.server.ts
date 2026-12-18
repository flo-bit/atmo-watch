import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getMediaCommunity } from '$lib/community.server';
import { loadMediaFriends } from '$lib/media-friends.server';
import { getStreamingMediaPage, TMDBError } from '$lib/tmdb.server';
import { mediaCanonicalPath, parseMediaRouteKind, parseTmdbId } from '@atmo-dev/kit/watch-data';
import { hasMovieMentions } from '$lib/server/movie-mentions';
import { wroteRecently } from '$lib/server/fresh';
import { afterThisTask, timed } from '$lib/server/timing';

function normalizeRegion(value: string | null | undefined) {
	const region = value?.trim().toUpperCase();
	return region && /^[A-Z]{2}$/.test(region) && region !== 'XX' ? region : null;
}

function getStreamingRegion(url: URL, request: Request) {
	const requested = normalizeRegion(url.searchParams.get('region'));
	if (requested) return requested;

	const cloudflareRequest = request as Request & { cf?: { country?: string } };
	const detected =
		normalizeRegion(cloudflareRequest.cf?.country) ??
		normalizeRegion(request.headers.get('cf-ipcountry'));
	if (detected) return detected;

	for (const language of (request.headers.get('accept-language') ?? '').split(',')) {
		try {
			const locale = new Intl.Locale(language.split(';')[0].trim().replace('_', '-'));
			const region = normalizeRegion(locale.region);
			if (region) return region;
		} catch {
			// Ignore malformed language tags.
		}
	}

	return null;
}

export const load: PageServerLoad = async ({
	cookies,
	locals,
	params,
	platform,
	request,
	setHeaders,
	url
}) => {
	const tmdbId = parseTmdbId(params.id);
	const creativeWorkType = parseMediaRouteKind(params.kind);

	if (!tmdbId || !creativeWorkType) {
		error(404, 'Not found');
	}

	try {
		// Resolve the catalog entry first: nonexistent IDs must not trigger community work.
		const mediaPage = await timed('tmdb', () =>
			getStreamingMediaPage(tmdbId, creativeWorkType, getStreamingRegion(url, request))
		);
		const [{ submittedVideos, ...community }, hasBlueskyPosts] = await Promise.all([
			timed('community', () =>
				getMediaCommunity({
					tmdbId,
					creativeWorkType,
					viewerDid: locals.did,
					fresh: Boolean(locals.did) && wroteRecently(cookies)
				})
			),
			creativeWorkType === 'movie' && hasMovieMentions(platform?.env.DB, tmdbId)
		]);
		// Per viewer and not awaited: friends stream in after the rest of the page.
		// Started only now, and after the response is on its way, so their queries
		// (over up to 2,500 people) do not hold up the page's own in D1, which runs
		// one statement at a time.
		const friends = locals.did
			? timed('friends', async () => {
					await afterThisTask();
					return loadMediaFriends(locals.did!, locals.client, { tmdbId, creativeWorkType });
				})
			: null;
		if (community.hasCommunityContent === false) {
			setHeaders({ 'X-Robots-Tag': 'noindex, nofollow' });
		}

		return {
			...mediaPage,
			videos: [...mediaPage.videos, ...submittedVideos],
			...community,
			...(hasBlueskyPosts ? { hasBlueskyPosts } : {}),
			friends,
			canonicalUrl: new URL(mediaCanonicalPath(mediaPage.item), url.origin).href,
			today: new Date().toISOString().slice(0, 10)
		};
	} catch (cause) {
		if (cause instanceof TMDBError && cause.http_status_code === 404) {
			error(404, 'Not found');
		}

		throw cause;
	}
};
