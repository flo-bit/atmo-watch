import type { Did } from '@atcute/lexicons';
import { getAtprotoCdnImageUrl } from '$lib/atproto/images';
import { contrail } from '$lib/contrail-client.server';
import { FAVORITE_SLOTS, pickFavoritesList } from '$lib/favorites';
import { getActorLists, getListItems, listItemToMedia, orderListItems } from '$lib/lists.server';
import { fillMissingPosters } from '$lib/tmdb-posters.server';
import type { MediaSummary } from '$lib/types';
import { mediaKey, yearOf } from '$lib/utils';
import type { ProfileFilmSort } from '$lib/profile';

export const PROFILE_PAGE_SIZE = 60;

type MediaRow = {
	creativeWorkType: string;
	tmdbId: number;
	title: string;
	posterUrl?: string;
	posterCid?: string;
	releaseDate?: string;
};

export type ProfileFilm = MediaSummary & { rating?: number };

export function toMedia(did: Did, row: MediaRow): MediaSummary | undefined {
	if (row.creativeWorkType !== 'movie' && row.creativeWorkType !== 'tv_show') return undefined;
	const cdnPoster = row.posterCid
		? getAtprotoCdnImageUrl({ did, blob: { cid: row.posterCid }, preset: 'feed_thumbnail' })
		: undefined;
	const url = cdnPoster ?? row.posterUrl;
	return {
		creativeWorkType: row.creativeWorkType,
		tmdbId: row.tmdbId,
		title: row.title,
		poster: url ? { source: 'remote', url } : null,
		year: yearOf(row.releaseDate)
	};
}

function pageCursor(page: number) {
	return page > 1 ? String((page - 1) * PROFILE_PAGE_SIZE) : undefined;
}

/** One page of everything a person watched, one entry per title with its latest rating. */
export async function getProfileFilms(did: Did, sort: ProfileFilmSort, page: number) {
	const response = await contrail.get('watch.atmo.review.getProfileFilms', {
		params: { actor: did, sort, limit: PROFILE_PAGE_SIZE, cursor: pageCursor(page) }
	});
	if (!response.ok) throw new Error(`Could not load profile films (${response.status})`);

	const films = response.data.items.flatMap((item): ProfileFilm[] => {
		const media = toMedia(did, item);
		return media ? [{ ...media, ...(item.rating ? { rating: item.rating } : {}) }] : [];
	});
	await fillMissingPosters(films);
	return { films, hasMore: Boolean(response.data.cursor) };
}

/** One page of a person's watchlist, newest first. */
export async function getProfileWatchlist(did: Did, page: number, limit = PROFILE_PAGE_SIZE) {
	const response = await contrail.get('watch.atmo.listItem.getProfileWatchlist', {
		params: { actor: did, limit, cursor: pageCursor(page) }
	});
	if (!response.ok) throw new Error(`Could not load profile watchlist (${response.status})`);

	const items = response.data.items.flatMap((item) => toMedia(did, item) ?? []);
	await fillMissingPosters(items);
	return { items, hasMore: Boolean(response.data.cursor) };
}

export async function getProfileStats(did: Did, year = new Date().getUTCFullYear()) {
	const response = await contrail.get('watch.atmo.review.getProfileStats', {
		params: { actor: did, year: String(year) }
	});
	if (!response.ok) throw new Error(`Could not load profile stats (${response.status})`);
	return response.data;
}

/** The first four titles of the person's favourites list, in list order, each once. */
export async function getProfileFavorites(
	lists: Awaited<ReturnType<typeof getActorLists>>
): Promise<MediaSummary[]> {
	const list = pickFavoritesList(lists);
	if (!list) return [];

	const items = orderListItems(await getListItems(list.uri), list.value.itemOrder);
	const seen = new Set<string>();
	const favorites = items
		.flatMap((item) => {
			const media = listItemToMedia(item);
			// A title listed twice would show twice, under one key.
			if (!media || seen.has(mediaKey(media))) return [];
			seen.add(mediaKey(media));
			return [media];
		})
		.slice(0, FAVORITE_SLOTS);
	await fillMissingPosters(favorites);
	return favorites;
}

/** One page of the person's liked films, newest first. */
export async function getProfileLiked(did: Did, page: number) {
	const response = await contrail.get('watch.atmo.listItem.getProfileLiked', {
		params: { actor: did, limit: PROFILE_PAGE_SIZE, cursor: pageCursor(page) }
	});
	if (!response.ok) throw new Error(`Could not load liked films (${response.status})`);

	const items = response.data.items.flatMap((item) => toMedia(did, item) ?? []);
	await fillMissingPosters(items);
	return { items, hasMore: Boolean(response.data.cursor) };
}
