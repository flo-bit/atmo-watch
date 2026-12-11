import { error } from '@sveltejs/kit';
import { getMediaVideosPage, TMDBError } from '$lib/tmdb.server';
import { parseMediaRouteKind, parseTmdbId } from '@atmo-dev/kit/watch-data';
import type { MediaVideo } from '$lib/types';
import { getCatalogSubmittedVideos } from '$lib/videos.server';
import { wroteRecently } from '$lib/server/fresh';
import type { PageServerLoad } from './$types';

function parseSeason(value: string | null) {
	if (value === null || !/^\d{1,3}$/.test(value)) return null;
	const season = Number(value);
	return Number.isSafeInteger(season) ? season : null;
}

export const load: PageServerLoad = async ({ cookies, locals, params, url }) => {
	const tmdbId = parseTmdbId(params.id);
	const creativeWorkType = parseMediaRouteKind(params.kind);
	if (!tmdbId || !creativeWorkType) error(404, 'Not found');

	try {
		const mediaPage = await getMediaVideosPage(tmdbId, creativeWorkType);
		const submittedVideos = await getCatalogSubmittedVideos(
			tmdbId,
			creativeWorkType,
			Boolean(locals.did) && wroteRecently(cookies)
		).catch((cause) => {
			console.error('Could not load submitted videos from Contrail', cause);
			return [];
		});
		const officialVideos: MediaVideo[] = mediaPage.videos.map((video) => ({
			...video,
			context: {
				creativeWorkType,
				tmdbId,
				title: mediaPage.item.title
			}
		}));
		const seenYouTubeIds = new Set<string>();
		const videos = [...submittedVideos, ...officialVideos].filter((video) => {
			if (seenYouTubeIds.has(video.key)) return false;
			seenYouTubeIds.add(video.key);
			return true;
		});

		return {
			item: mediaPage.item,
			seasons: mediaPage.seasons,
			videos,
			initialSeason: parseSeason(url.searchParams.get('season'))
		};
	} catch (cause) {
		if (cause instanceof TMDBError && cause.http_status_code === 404) error(404, 'Not found');
		throw cause;
	}
};
