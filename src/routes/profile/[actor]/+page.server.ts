import { pickFavoritesList } from '@atmo-dev/kit/watch-data';
import { getActorLists, getProfileMediaLists } from '$lib/lists.server';
import {
	getProfileFavorites,
	getProfileFilms,
	getProfileLiked,
	getProfileStats,
	getProfileWatchlist
} from '$lib/profile.server';
import {
	PROFILE_FILM_SORTS,
	PROFILE_TABS,
	type ProfileFilmSort,
	type ProfileTab
} from '$lib/profile';
import { getProfileReviewsPage } from '$lib/reviews.server';
import { loadProfileRoute, profileRouteDid } from '$lib/profile-route.server';
import type { PageServerLoad } from './$types';

const REVIEW_PAGE_SIZE = 30;
const MAX_PAGE = 1_000;

function readPage(value: string | null) {
	const page = Number(value ?? 1);
	return Number.isInteger(page) && page >= 1 && page <= MAX_PAGE ? page : 1;
}

function logged<T>(label: string, fallback: T) {
	return (cause: unknown) => {
		console.error(`Could not load profile ${label}`, cause);
		return fallback;
	};
}

export const load: PageServerLoad = async ({ locals, params, url }) => {
	const did = await profileRouteDid(params.actor);
	const profile = loadProfileRoute(params.actor);
	const rawTab = url.searchParams.get('tab');
	const tab: ProfileTab =
		PROFILE_TABS.includes(rawTab as ProfileTab) && rawTab !== 'diary'
			? (rawTab as ProfileTab)
			: 'films';
	const rawSort = url.searchParams.get('sort');
	const sort: ProfileFilmSort = PROFILE_FILM_SORTS.includes(rawSort as ProfileFilmSort)
		? (rawSort as ProfileFilmSort)
		: 'date';
	const page = readPage(url.searchParams.get('page'));

	// Everything starts at once; only the favourites and list cards wait for the lists.
	const fromLists = getActorLists(did, { previews: tab === 'lists' })
		.catch(logged('lists', []))
		.then(async (listRecords) => {
			const favoritesList = pickFavoritesList(listRecords);
			const [lists, favorites] = await Promise.all([
				// The favourites list already shows as the favourite four.
				profile.then((author) =>
					getProfileMediaLists(
						author,
						listRecords.filter((record) => record !== favoritesList),
						{ posters: tab === 'lists' }
					)
				),
				getProfileFavorites(listRecords).catch(logged('favorites', []))
			]);
			return { lists, favorites };
		});
	const [{ lists, favorites }, stats, films, reviews, watchlist, liked] = await Promise.all([
		fromLists,
		getProfileStats(did).catch(logged('stats', null)),
		tab === 'films'
			? getProfileFilms(did, sort, page).catch(logged('films', null))
			: Promise.resolve(null),
		tab === 'reviews'
			? getProfileReviewsPage({
					actor: did,
					limit: REVIEW_PAGE_SIZE,
					viewerDid: locals.did,
					written: true
				}).catch(logged('reviews', null))
			: Promise.resolve(null),
		tab === 'watchlist'
			? getProfileWatchlist(did, page).catch(logged('watchlist', null))
			: Promise.resolve(null),
		tab === 'liked'
			? getProfileLiked(did, page).catch(logged('liked', null))
			: Promise.resolve(null),
		// A missing profile is a 404, even when its queries were already running.
		profile
	]);

	return {
		tab,
		sort,
		page,
		isOwnProfile: locals.did === did,
		favorites,
		stats: stats && { ...stats, lists: lists.length },
		films,
		reviews,
		watchlist,
		liked,
		lists
	};
};
