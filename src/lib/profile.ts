export const PROFILE_TABS = ['films', 'diary', 'reviews', 'watchlist', 'liked', 'lists'] as const;
export type ProfileTab = Exclude<(typeof PROFILE_TABS)[number], 'diary'>;

export const PROFILE_FILM_SORTS = ['date', 'rating', 'year'] as const;
export type ProfileFilmSort = (typeof PROFILE_FILM_SORTS)[number];
