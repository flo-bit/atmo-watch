import type {
	MediaIdentity,
	MediaImage,
	MediaSummary,
	ReviewCardModel,
	WatchActor
} from '@atmo-dev/kit/watch-data';

export type TopRatedMedia = MediaIdentity & {
	score: number;
	weightedScore: number;
	ratingCount: number;
};

export type MediaDetails = MediaSummary & {
	backdrop: MediaImage | null;
	overview: string;
	releaseDate: string | null;
	runtime: number | null;
	genres: string[];
	numberOfSeasons: number | null;
	numberOfEpisodes: number | null;
	status: string | null;
	tmdbScore: number | null;
	tmdbRatingCount: number;
};

export type MediaLogo = {
	path: string;
	width: number;
	height: number;
};

export type MediaFeature = {
	item: MediaDetails;
	logo: MediaLogo | null;
	popfeedScore: number | null;
	popfeedRatingCount: number;
	imdbId: string | null;
	imdbVotes: string | null;
	ratings: ExternalRating[];
};

export type MediaVideoContext = {
	creativeWorkType: 'movie' | 'tv_show' | 'tv_season' | 'tv_episode';
	tmdbId: number;
	tmdbTvSeriesId?: number;
	seasonNumber?: number;
	episodeNumber?: number;
	title: string;
	seriesTitle?: string;
};

export type MediaVideo = {
	id: string;
	key: string;
	name: string;
	type: string;
	official: boolean;
	byline?: string;
	thumbnailUrl?: string;
	containsSpoilers?: boolean;
	context?: MediaVideoContext;
	recordAuthor?: string;
	recordKey?: string;
};

export type TvEpisodeSummary = {
	id: number;
	name: string;
	overview: string;
	seasonNumber: number;
	episodeNumber: number;
	episodeType: string | null;
	airDate: string | null;
	runtime: number | null;
	still: MediaImage | null;
};

export type TvSeasonSummary = {
	id: number;
	name: string;
	overview: string;
	seasonNumber: number;
	episodeCount: number;
	airDate: string | null;
	poster: MediaImage | null;
};

export type MediaCredit = MediaSummary & {
	order: number;
	episodeCount: number | null;
	popularity: number;
	voteCount: number;
};

export type ReviewFeedPage = {
	reviews: ReviewCardModel[];
	cursor: string | null;
};

export type ReviewCommentModel = {
	uri: string;
	cid?: string;
	author: WatchActor;
	text: string;
	createdAt: string;
	parentUri: string;
	rootUri: string | null;
};

export type ExternalRating = {
	source: string;
	value: string;
};

export type WatchProvider = {
	id: number;
	name: string;
	logo_path: string;
};

export type StreamingAvailability = {
	region: string;
	region_name: string;
	link: string | null;
	providers: WatchProvider[];
};

export type CastMember = {
	id: number;
	creditId: string;
	name: string;
	character: string;
	profile_path: string | null;
};

/** A director (films) or creator (shows). */
export type CrewCredit = {
	id: number;
	name: string;
};

export type PersonDetails = {
	id: number;
	name: string;
	biography: string;
	birthday: string | null;
	deathday: string | null;
	profile_path: string | null;
};

export type DiaryEntry = {
	/** The review or watched-list item this entry comes from. */
	uri: string;
	kind: 'review' | 'watched';
	/** `YYYY-MM-DD` */
	watchedDate: string;
	media: MediaSummary & { year: string | null };
	/** 1–10, or 0 without a rating. */
	rating: number;
	isRevisit: boolean;
	hasText: boolean;
};

export type DiaryPage = {
	entries: DiaryEntry[];
	cursor: string | null;
};

/** The viewer's toggles for one title, as shown on posters. */
export type PosterState = {
	watchlistTargets?: Array<{ uri: string; cid: string }>;
	watched: boolean;
	liked: boolean;
	watchlisted: boolean;
	/** Diary entries; while there are any, the title stays watched. */
	diaryEntries: number;
};
