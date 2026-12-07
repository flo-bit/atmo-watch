import type { Did } from '@atcute/lexicons';
import { getAtprotoCdnImageUrl } from '$lib/atproto/images';
import { contrail } from '$lib/contrail-client.server';
import { FAVORITE_SLOTS, pickFavoritesList } from '$lib/favorites';
import { isLikedList } from '$lib/liked';
import { getActorLists, getListItems, listItemToMedia, orderListItems } from '$lib/lists.server';
import type { MediaSummary } from '$lib/types';
import type { ProfileFilmSort } from '$lib/profile';

export const PROFILE_PAGE_SIZE = 60;

type MediaRow = {
	creativeWorkType: string;
	tmdbId: number;
	title: string;
	posterUrl?: string;
	posterCid?: string;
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
		poster: url ? { source: 'remote', url } : null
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
	return { films, hasMore: Boolean(response.data.cursor) };
}

/** One page of a person's watchlist, newest first. */
export async function getProfileWatchlist(did: Did, page: number, limit = PROFILE_PAGE_SIZE) {
	const response = await contrail.get('watch.atmo.listItem.getProfileWatchlist', {
		params: { actor: did, limit, cursor: pageCursor(page) }
	});
	if (!response.ok) throw new Error(`Could not load profile watchlist (${response.status})`);

	return {
		items: response.data.items.flatMap((item) => toMedia(did, item) ?? []),
		hasMore: Boolean(response.data.cursor)
	};
}

export async function getProfileStats(did: Did, year = new Date().getUTCFullYear()) {
	const response = await contrail.get('watch.atmo.review.getProfileStats', {
		params: { actor: did, year: String(year) }
	});
	if (!response.ok) throw new Error(`Could not load profile stats (${response.status})`);
	return response.data;
}

/** The first four items of the person's favourites list, in list order. */
export async function getProfileFavorites(
	lists: Awaited<ReturnType<typeof getActorLists>>
): Promise<MediaSummary[]> {
	const list = pickFavoritesList(lists);
	if (!list) return [];

	const items = orderListItems(await getListItems(list.uri), list.value.itemOrder);
	return items.flatMap((item) => listItemToMedia(item) ?? []).slice(0, FAVORITE_SLOTS);
}

/** One page of the person's liked films, newest first. */
export async function getProfileLiked(
	lists: Awaited<ReturnType<typeof getActorLists>>,
	page: number
) {
	const list = lists.find((record) => isLikedList(record.value));
	if (!list) return { items: [], hasMore: false };

	const items = orderListItems(await getListItems(list.uri), undefined).flatMap(
		(item) => listItemToMedia(item) ?? []
	);
	const start = (page - 1) * PROFILE_PAGE_SIZE;
	return {
		items: items.slice(start, start + PROFILE_PAGE_SIZE),
		hasMore: items.length > start + PROFILE_PAGE_SIZE
	};
}
