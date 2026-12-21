import { env } from '$env/dynamic/private';
import {
	cachePublicData,
	getPersistentPublicDataCache,
	getPublicDataCache,
	hasLocalNegative,
	readPublicDataCache,
	writePublicDataCache
} from '$lib/cache.server';
import {
	getMediaArtworkOverride,
	getMediaArtworkRevision,
	type MediaArtworkOverride
} from '$lib/media-curation.server';
import { getMediaRatingSummary, getTopRatedMedia } from '$lib/reviews.server';
import { getTmdbJson } from '$lib/tmdb-request.server';
import { catalogRead } from './catalog-cache.server';
import { mediaKey } from '@atmo-dev/kit/watch-data';
import { DeadlineError, fetchWithDeadline, withTimeout } from '$lib/upstream.server';
import {
	TMDBError,
	type TMDB,
	type MultiSearchResultItem,
	type TVSeasonDetailsWithAppends,
	type PersonDetailsWithAppends,
	type Cast,
	type MediaWatchProviders,
	type MovieDetails,
	type MovieDetailsWithAppends,
	type MovieResultItem,
	type PersonCombinedCastCredit,
	type PersonCombinedCrewCredit,
	type PersonDetails as TmdbPersonDetails,
	type TVDetailsWithAppends,
	type TVEpisodeItem,
	type TVSeasonItem,
	type TVSeriesDetails,
	type TVSeriesResultItem,
	type VideoItem,
	type WatchProvider as TmdbWatchAvailability,
	type WatchProviderItem as TmdbWatchProvider
} from '@lorenzopant/tmdb';
import { findTitle, type TitleSearch } from './letterboxd/match';
import type { MixSource } from './mix';
import type {
	MediaIdentity,
	MediaImage,
	MediaSummary,
	SupportedCreativeWorkType
} from '@atmo-dev/kit/watch-data';
import type {
	CastMember,
	CrewCredit,
	ExternalRating,
	MediaCredit,
	MediaDetails,
	MediaFeature,
	MediaLogo,
	MediaVideo,
	PersonDetails,
	StreamingAvailability,
	TvEpisodeSummary,
	TvSeasonSummary,
	WatchProvider
} from './types';

const MEDIA_APPENDS: [
	'credits',
	'recommendations',
	'external_ids',
	'videos',
	'watch/providers',
	'images'
] = ['credits', 'recommendations', 'external_ids', 'videos', 'watch/providers', 'images'];
const PERSON_APPENDS: ['combined_credits'] = ['combined_credits'];
const TV_SEASON_APPENDS: ['videos'] = ['videos'];

const HOUR = 60 * 60;
const WEEK = 7 * 24 * HOUR;
const MEDIA_DATA_TTL = WEEK;
const OMDB_DATA_TTL = 30 * 24 * HOUR;
const OMDB_TRANSIENT_FAILURE_TTL = HOUR;
const TV_SCHEDULE_TTL = 3 * HOUR;
const DISCOVERY_TTL = 6 * HOUR;
const SEARCH_TTL = HOUR;

const EMPTY_OMDB_DATA: OmdbData = {
	ratings: [],
	imdbVotes: null
};

type OmdbData = {
	ratings: ExternalRating[];
	imdbVotes: string | null;
	degraded?: boolean;
};

type OmdbFetchResult = {
	data: OmdbData;
	cacheable: boolean;
};

type OmdbResponse = {
	Response: 'True' | 'False';
	Error?: string;
	Ratings?: Array<{ Source: string; Value: string }>;
	imdbVotes?: string;
};

type MediaSummarySource =
	MovieDetails | MovieResultItem | TVSeriesDetails | TVSeriesResultItem | PersonCombinedCastCredit;
type MediaDetailsSource =
	MovieDetailsWithAppends<typeof MEDIA_APPENDS> | TVDetailsWithAppends<typeof MEDIA_APPENDS>;
type MediaCoreDetailsSource = MovieDetails | TVSeriesDetails;
type TmdbMediaType = 'movie' | 'tv';

let omdbBlock: { keyFingerprint: string; until: number } | undefined;

function invalidResponse(): never {
	throw new TMDBError('Incomplete TMDB response', 502);
}

/** Adult titles and people are treated as missing everywhere, like in search. */
function adultNotFound() {
	return new TMDBError('Adult catalog entries are not available', 404);
}

function rows(value: unknown) {
	return (
		Array.isArray(value) &&
		value.every((row) => row !== null && typeof row === 'object' && !Array.isArray(row))
	);
}

function mediaCacheKey(type: SupportedCreativeWorkType, id: number) {
	return `tmdb:media:v4:${type}:${id}`;
}

function validDate(value: unknown) {
	return value === null || typeof value === 'string';
}

function optionalDate(value: unknown) {
	return typeof value === 'string' && value ? value : null;
}

function validSeries(source: TVSeriesDetails) {
	return (
		typeof source.name === 'string' &&
		validDate(source.first_air_date) &&
		Array.isArray(source.episode_run_time) &&
		rows(source.genres) &&
		rows(source.seasons ?? []) &&
		rows(source.created_by ?? []) &&
		rows(source.networks ?? [])
	);
}

/** Unvalidated provider values can be any JSON: a non-object has none of the keys. */
function pick<T extends object, K extends keyof T>(source: T, keys: readonly K[]): Pick<T, K> {
	const picked = {} as Pick<T, K>;
	if (source === null || typeof source !== 'object') return picked;
	for (const key of keys) if (key in source) picked[key] = source[key];
	return picked;
}

/** Trims the rows of a list. Anything else is kept as it came, for readers to treat as before. */
function pickRows<T extends object, K extends keyof T>(
	value: T[] | undefined,
	keys: readonly K[],
	limit = Infinity
) {
	if (!Array.isArray(value)) return value;
	return value.slice(0, limit).map((row) => pick(row, keys));
}

function compactEpisode<T extends TVEpisodeItem | null | undefined>(episode: T): T {
	if (!episode) return episode;
	return pick(episode as TVEpisodeItem, [
		'id',
		'name',
		'overview',
		'season_number',
		'episode_number',
		'episode_type',
		'air_date',
		'runtime',
		'still_path'
	]) as T;
}

/**
 * The cached title keeps TMDB's shape but only the fields this module reads.
 * A full response is several hundred KB (all crew, every region's rent and buy
 * offers, posters, image metadata), and almost every request parses it again
 * from the data-center cache in a cold isolate. Entries written before this
 * were full responses and stay valid: the kept fields are a subset.
 *
 * When reading a new field from a cached title, add it here first.
 */
function compactMediaSource(details: MediaDetailsSource): MediaDetailsSource {
	// Readers tell films from series by `release_date`, the page source by
	// `first_air_date`. Keep whichever the response carries, even both.
	const series = details as Partial<TVSeriesDetails>;
	const film = details as Partial<MovieDetails>;
	const core = {
		...pick(details, ['id', 'adult', 'poster_path', 'backdrop_path', 'overview']),
		...pick(details, ['vote_average', 'vote_count']),
		...('first_air_date' in details
			? {
					...pick(series, [
						'name',
						'first_air_date',
						'episode_run_time',
						'number_of_seasons',
						'number_of_episodes',
						'status'
					]),
					last_episode_to_air: compactEpisode(series.last_episode_to_air),
					next_episode_to_air: compactEpisode(series.next_episode_to_air),
					seasons: pickRows(series.seasons, [
						'id',
						'name',
						'overview',
						'season_number',
						'episode_count',
						'air_date',
						'poster_path'
					]),
					created_by: pickRows(series.created_by, ['id', 'name']),
					networks: pickRows(series.networks, ['id', 'name'])
				}
			: {}),
		...('release_date' in details
			? {
					...pick(film, ['title', 'release_date', 'runtime']),
					production_companies: pickRows(film.production_companies, ['id', 'name'], 1)
				}
			: {})
	};
	const providers = details['watch/providers'].results as Partial<
		Record<string, TmdbWatchAvailability>
	>;
	return {
		...core,
		genres: details.genres.map((genre) => pick(genre, ['id', 'name'])),
		credits: {
			cast: details.credits.cast.map((person) =>
				pick(person, ['adult', 'id', 'credit_id', 'name', 'character', 'profile_path'])
			),
			// Only directors are read (see toMainCrew and getReviewRecordMetadata).
			crew: details.credits.crew
				.filter((credit) => credit.job === 'Director')
				.map((credit) => pick(credit, ['adult', 'id', 'name', 'job']))
		},
		recommendations: {
			results: details.recommendations.results.map((item) =>
				pick(item as MovieResultItem & TVSeriesResultItem, [
					'adult',
					'id',
					'title',
					'name',
					'poster_path',
					'vote_count'
				])
			)
		},
		external_ids: pick(details.external_ids, ['imdb_id']),
		videos: {
			results: details.videos.results.map((video) =>
				pick(video, ['id', 'key', 'name', 'site', 'type', 'official', 'published_at'])
			)
		},
		'watch/providers': {
			results: Object.fromEntries(
				Object.entries(providers).map(([region, offers]) => [
					region,
					{
						link: offers?.link,
						flatrate: (offers?.flatrate ?? []).map((provider) =>
							pick(provider, ['provider_id', 'provider_name', 'logo_path', 'display_priority'])
						)
					}
				])
			)
		},
		images: {
			backdrops: details.images.backdrops.map((image) => pick(image, ['file_path'])),
			logos: details.images.logos.map((image) =>
				pick(image, ['iso_639_1', 'file_path', 'width', 'height'])
			)
		}
	} as unknown as MediaDetailsSource;
}

function getMediaSource(
	tmdbId: number,
	creativeWorkType: SupportedCreativeWorkType,
	cache: ReturnType<typeof getPublicDataCache>,
	signal?: AbortSignal
) {
	return catalogRead(
		cache,
		mediaCacheKey(creativeWorkType, tmdbId),
		async (deadline) => {
			const details = await getTmdbJson<MediaDetailsSource>(
				`${creativeWorkType === 'movie' ? 'movie' : 'tv'}/${tmdbId}`,
				{ append_to_response: MEDIA_APPENDS.join(','), include_image_language: 'en,null' },
				deadline
			);
			if (details?.id !== tmdbId) invalidResponse();
			if (details.adult) throw adultNotFound();
			if (
				!rows(details.genres) ||
				!rows(details.images?.backdrops) ||
				!rows(details.images?.logos) ||
				!rows(details.credits?.cast) ||
				!rows(details.credits?.crew) ||
				!rows(details.recommendations?.results) ||
				!rows(details.videos?.results) ||
				!details.external_ids ||
				!details['watch/providers']?.results ||
				Object.values(details['watch/providers'].results).some(
					(region) => !rows(region?.flatrate ?? [])
				) ||
				(creativeWorkType === 'movie'
					? !('release_date' in details) ||
						!validDate(details.release_date) ||
						typeof details.title !== 'string' ||
						!rows(details.production_companies ?? [])
					: !('first_air_date' in details) || !validSeries(details))
			)
				invalidResponse();
			return { ...compactMediaSource(details), fetchedAt: Date.now() };
		},
		{ signal }
	);
}

/** A fresh expanded series response already contains the complete schedule. */
async function getPageSource(tmdbId: number, type: SupportedCreativeWorkType) {
	const started = Date.now();
	const details = await getMediaSource(tmdbId, type, getPublicDataCache(MEDIA_DATA_TTL));
	if (!('first_air_date' in details)) return { details, tvDetails: null };
	const denyKey = mediaCacheKey(type, tmdbId);
	const budget = Math.min(900, 2500 - (Date.now() - started));
	let tvDetails: TVSeriesDetails = details;
	if (budget > 0 && Date.now() - details.fetchedAt >= TV_SCHEDULE_TTL * 1000) {
		try {
			tvDetails = await catalogRead(
				getPublicDataCache(TV_SCHEDULE_TTL),
				`tmdb:tv-schedule:v2:${tmdbId}`,
				async (deadline) => {
					const current = await getTmdbJson<TVSeriesDetails>(`tv/${tmdbId}`, {}, deadline);
					if (current?.id !== tmdbId) invalidResponse();
					if (current.adult) throw adultNotFound();
					if (!validSeries(current) || !rows(current.seasons)) invalidResponse();
					return current;
				},
				{ timeoutMs: budget, denyKey }
			);
		} catch (cause) {
			if (cause instanceof TMDBError && cause.http_status_code === 404) throw cause;
		}
	}
	// Never serve an already-captured snapshot over a concurrent exclusion.
	if (hasLocalNegative(denyKey)) throw new TMDBError('Catalog entry not found', 404);
	return { details, tvDetails };
}

function fromTmdbMediaType(mediaType: TmdbMediaType): SupportedCreativeWorkType {
	return mediaType === 'tv' ? 'tv_show' : 'movie';
}

function toTmdbImage(path: string | null | undefined): MediaImage | null {
	return path ? { source: 'tmdb', path } : null;
}

function toMediaSummary(
	source: MediaSummarySource,
	creativeWorkType: SupportedCreativeWorkType
): MediaSummary {
	return {
		tmdbId: source.id,
		creativeWorkType,
		title: 'title' in source ? source.title : source.name,
		poster: toTmdbImage(source.poster_path)
	};
}

function toMediaDetails(
	source: MediaCoreDetailsSource,
	creativeWorkType: SupportedCreativeWorkType
): MediaDetails {
	const metadata =
		'release_date' in source
			? {
					releaseDate: source.release_date || null,
					runtime: source.runtime ?? null,
					numberOfSeasons: null,
					numberOfEpisodes: null,
					status: null
				}
			: {
					releaseDate: source.first_air_date || null,
					runtime: source.episode_run_time[0] ?? source.last_episode_to_air?.runtime ?? null,
					numberOfSeasons: source.number_of_seasons || null,
					numberOfEpisodes: source.number_of_episodes || null,
					status: source.status ?? null
				};

	return {
		...toMediaSummary(source, creativeWorkType),
		backdrop: toTmdbImage(source.backdrop_path),
		overview: source.overview ?? '',
		genres: source.genres.map((genre) => genre.name),
		tmdbScore: source.vote_count > 0 ? source.vote_average : null,
		tmdbRatingCount: source.vote_count,
		...metadata
	};
}

function toMediaCredit(source: PersonCombinedCastCredit | PersonCombinedCrewCredit): RankedCredit {
	return {
		...toMediaSummary(source, fromTmdbMediaType(source.media_type)),
		order: source.media_type === 'movie' && 'order' in source ? source.order : 0,
		episodeCount: source.media_type === 'tv' ? source.episode_count : null,
		popularity: source.popularity,
		voteCount: source.vote_count
	};
}

function toCastMember(person: Cast): CastMember {
	return {
		id: person.id,
		creditId: person.credit_id,
		name: person.name,
		character: person.character,
		profile_path: person.profile_path ?? null
	};
}

/** Directors of a film or creators of a show, in TMDB's order, without duplicates. */
function toMainCrew(details: MediaDetailsSource): CrewCredit[] {
	const people =
		'release_date' in details
			? details.credits.crew.filter((credit) => credit.job === 'Director' && !credit.adult)
			: (details.created_by ?? []);
	const seen = new Set<number>();
	return people.flatMap((person) => {
		if (seen.has(person.id)) return [];
		seen.add(person.id);
		return [{ id: person.id, name: person.name }];
	});
}

function toTvEpisode(source: TVEpisodeItem | null | undefined): TvEpisodeSummary | null {
	if (!source) return null;
	return {
		id: source.id,
		name: source.name,
		overview: source.overview ?? '',
		seasonNumber: source.season_number,
		episodeNumber: source.episode_number,
		episodeType: source.episode_type ?? null,
		airDate: optionalDate(source.air_date),
		runtime: source.runtime ?? null,
		still: toTmdbImage(source.still_path)
	};
}

function toTvSeason(source: TVSeasonItem): TvSeasonSummary {
	return {
		id: source.id,
		name: source.name,
		overview: source.overview ?? '',
		seasonNumber: source.season_number,
		episodeCount: source.episode_count,
		airDate: optionalDate(source.air_date),
		poster: toTmdbImage(source.poster_path)
	};
}

function toBackdropOptions(source: MediaDetailsSource): MediaImage[] {
	const paths = [source.backdrop_path, ...source.images.backdrops.map((image) => image.file_path)];
	return [...new Set(paths.filter((path): path is string => Boolean(path)))].map((path) => ({
		source: 'tmdb',
		path
	}));
}

function toBackdropGallery(source: MediaDetailsSource): MediaImage[] {
	return toBackdropOptions(source).slice(0, 6);
}

function getTitleLogo(source: MediaDetailsSource): MediaLogo | null {
	const logos = source.images.logos;
	const logo =
		logos.find((candidate) => candidate.iso_639_1 === 'en') ??
		logos.find((candidate) => !candidate.iso_639_1) ??
		logos[0];

	return logo ? { path: logo.file_path, width: logo.width, height: logo.height } : null;
}

function toLogoOptions(source: MediaDetailsSource): MediaLogo[] {
	const defaultLogo = getTitleLogo(source);
	const candidates = [
		...(defaultLogo ? [defaultLogo] : []),
		...source.images.logos.map((logo) => ({
			path: logo.file_path,
			width: logo.width,
			height: logo.height
		}))
	];
	const seen = new Set<string>();
	return candidates.filter((logo) => {
		if (seen.has(logo.path)) return false;
		seen.add(logo.path);
		return true;
	});
}

function resolveMediaArtwork(
	source: MediaDetailsSource,
	override: MediaArtworkOverride | null,
	defaultBackdropPath: string | null = source.backdrop_path ?? null
) {
	const backdrops = toBackdropOptions(source);
	const logos = toLogoOptions(source);
	const backdropPaths = new Set(
		backdrops.flatMap((image) => (image.source === 'tmdb' ? [image.path] : []))
	);
	const backdropOverridePath =
		override?.backdropPath && backdropPaths.has(override.backdropPath)
			? override.backdropPath
			: null;
	const logoOverride = override?.logoPath
		? (logos.find((logo) => logo.path === override.logoPath) ?? null)
		: null;

	return {
		backdrop: toTmdbImage(backdropOverridePath ?? defaultBackdropPath),
		logo: logoOverride ?? getTitleLogo(source),
		backdropOverridePath,
		logoOverridePath: logoOverride?.path ?? null,
		artworkRevision: override?.updatedAt ?? null,
		backdrops,
		logos
	};
}

/** A filmography credit with the inputs of its ranking. */
type RankedCredit = MediaSummary & {
	order: number;
	episodeCount: number | null;
	popularity: number;
	voteCount: number;
};

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });

function getRegionName(code: string) {
	return regionNames.of(code) ?? code;
}

function toWatchProviders(providers: TmdbWatchProvider[] | undefined): WatchProvider[] {
	return [...(providers ?? [])]
		.sort((left, right) => left.display_priority - right.display_priority)
		.map((provider) => ({
			id: provider.provider_id,
			name: provider.provider_name,
			logo_path: provider.logo_path
		}));
}

function toStreamingAvailability(
	providers: MediaWatchProviders,
	requestedRegion: string
): StreamingAvailability {
	const region = requestedRegion.toUpperCase();
	const results = providers.results as Partial<Record<string, TmdbWatchAvailability>>;
	const selected = results[region];

	return {
		region,
		region_name: getRegionName(region),
		link: selected?.link ?? null,
		providers: toWatchProviders(selected?.flatrate)
	};
}

function toMediaVideos(videos: VideoItem[]): MediaVideo[] {
	const typeOrder = new Map([
		['Trailer', 0],
		['Teaser', 1],
		['Clip', 2],
		['Featurette', 3],
		['Behind the Scenes', 4]
	]);
	const seen = new Set<string>();

	return [...videos]
		.filter((video) => {
			if (video.site !== 'YouTube' || !video.key || seen.has(video.key)) return false;
			seen.add(video.key);
			return true;
		})
		.sort(
			(left, right) =>
				Number(right.official) - Number(left.official) ||
				(typeOrder.get(left.type) ?? 99) - (typeOrder.get(right.type) ?? 99) ||
				String(right.published_at ?? '').localeCompare(String(left.published_at ?? ''))
		)
		.slice(0, 12)
		.map((video) => ({
			id: video.id || video.key,
			key: video.key,
			name: video.name || video.type,
			type: video.type,
			official: video.official
		}));
}

function getTrailerUrl(videos: VideoItem[]) {
	const trailer =
		videos.find(
			(video) => video.site === 'YouTube' && video.type === 'Trailer' && video.official
		) ??
		videos.find((video) => video.site === 'YouTube' && video.type === 'Trailer') ??
		videos.find((video) => video.site === 'YouTube' && video.type === 'Teaser' && video.official) ??
		videos.find((video) => video.site === 'YouTube' && video.type === 'Teaser');

	return trailer ? `https://www.youtube.com/watch?v=${encodeURIComponent(trailer.key)}` : null;
}

function toPersonDetails(person: TmdbPersonDetails): PersonDetails {
	return {
		id: person.id,
		name: person.name,
		biography: person.biography ?? '',
		birthday: person.birthday ?? null,
		deathday: person.deathday ?? null,
		profile_path: person.profile_path ?? null
	};
}

function getOmdbQuotaFailureTtl() {
	const now = new Date();
	const nextUtcDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
	return Math.max(HOUR, Math.ceil((nextUtcDay - now.getTime()) / 1000));
}

function isOmdbQuotaFailure(response: Response, data: OmdbResponse | null) {
	return response.status === 429 || /request limit reached/i.test(data?.Error ?? '');
}

async function getOmdbKeyFingerprint(apiKey: string) {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(apiKey));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function loadRatings(
	imdbId: string,
	cache: ReturnType<typeof getPersistentPublicDataCache>,
	failureCache: ReturnType<typeof getPublicDataCache>,
	quotaCache: ReturnType<typeof getPublicDataCache>,
	signal?: AbortSignal
): Promise<OmdbData> {
	const ratingsKey = `omdb:ratings:${imdbId}`;
	const cached = await readPublicDataCache<OmdbFetchResult>(cache, ratingsKey);
	if (cached !== undefined) return cached.data;
	const apiKey = env.OMDB_API_KEY;
	if (!apiKey) return EMPTY_OMDB_DATA;

	const keyFingerprint = await getOmdbKeyFingerprint(apiKey);
	const now = Date.now();
	const quotaKey = `omdb:quota-exhausted:${keyFingerprint}`;
	if (
		(omdbBlock?.keyFingerprint === keyFingerprint && now < omdbBlock.until) ||
		(await readPublicDataCache<boolean>(quotaCache, quotaKey)) === true
	) {
		return EMPTY_OMDB_DATA;
	}

	const failureKey = `omdb:failure:${keyFingerprint}:${imdbId}`;
	if ((await readPublicDataCache<boolean>(failureCache, failureKey)) === true) {
		return { ...EMPTY_OMDB_DATA, degraded: true };
	}

	const url = new URL('https://www.omdbapi.com/');
	url.searchParams.set('i', imdbId);
	url.searchParams.set('apikey', apiKey);

	let response: Response;
	let data: OmdbResponse;

	try {
		response = await fetchWithDeadline(url, { signal }, 1_800);
		// Quota refusals can be plain text or empty, not OMDb JSON.
		data =
			response.status === 429 ? { Response: 'False' } : ((await response.json()) as OmdbResponse);
	} catch (cause) {
		console.error(`OMDb request for ${imdbId} failed`, cause);
		await writePublicDataCache(failureCache, failureKey, true);
		return { ...EMPTY_OMDB_DATA, degraded: true };
	}

	if (isOmdbQuotaFailure(response, data)) {
		const ttl = getOmdbQuotaFailureTtl();
		omdbBlock = { keyFingerprint, until: Date.now() + ttl * 1000 };
		await writePublicDataCache(quotaCache, quotaKey, true);
		console.warn(`OMDb request quota is exhausted; pausing requests for ${ttl} seconds`);
		return EMPTY_OMDB_DATA;
	}

	if (!response.ok) {
		console.warn(`OMDb request for ${imdbId} failed with HTTP ${response.status}`);
		await writePublicDataCache(failureCache, failureKey, true);
		return { ...EMPTY_OMDB_DATA, degraded: true };
	}

	const result: OmdbFetchResult =
		data.Response === 'False'
			? { data: EMPTY_OMDB_DATA, cacheable: true }
			: {
					data: {
						ratings: (data.Ratings ?? []).map((rating) => ({
							source: rating.Source,
							value: rating.Value
						})),
						imdbVotes: data.imdbVotes && data.imdbVotes !== 'N/A' ? data.imdbVotes : null
					},
					cacheable: true
				};

	await writePublicDataCache(cache, ratingsKey, result);
	return result.data;
}

export function getRatings(
	imdbId: string,
	cache = getPersistentPublicDataCache(OMDB_DATA_TTL),
	failureCache = getPublicDataCache(OMDB_TRANSIENT_FAILURE_TTL),
	quotaCache = getPublicDataCache(getOmdbQuotaFailureTtl()),
	signal?: AbortSignal
): Promise<OmdbData> {
	// Only share settled cache entries. On Workers, a disconnect can cancel
	// the owner's I/O and leave another request awaiting its promise forever.
	return withTimeout(
		'OMDb enrichment',
		3_500,
		(deadlineSignal) => loadRatings(imdbId, cache, failureCache, quotaCache, deadlineSignal),
		signal
	).catch(() => {
		console.warn(`OMDb enrichment unavailable for ${imdbId}`);
		return { ...EMPTY_OMDB_DATA, degraded: true };
	});
}

/** Preserve the resolved shape for callers that need all ratings. */
export async function getMediaPage(...args: Parameters<typeof getStreamingMediaPage>) {
	const { externalRatings, ...page } = await getStreamingMediaPage(...args);
	const { imdbVotes, ratings } = await externalRatings;
	return { ...page, imdb_votes: imdbVotes, ratings };
}

export async function getStreamingMediaPage(
	tmdbId: number,
	creativeWorkType: SupportedCreativeWorkType,
	region: string | null
) {
	const omdbCache = getPersistentPublicDataCache(OMDB_DATA_TTL);
	const omdbFailureCache = getPublicDataCache(OMDB_TRANSIENT_FAILURE_TTL);
	const omdbQuotaCache = getPublicDataCache(getOmdbQuotaFailureTtl());
	const [{ details, tvDetails }, override] = await Promise.all([
		getPageSource(tmdbId, creativeWorkType),
		getMediaArtworkOverride(creativeWorkType, tmdbId)
	]);
	// Start in parallel with community reads. A rejected promise must never
	// escape while the route is still deciding its robots headers.
	const externalRatings = details.external_ids.imdb_id
		? getRatings(details.external_ids.imdb_id, omdbCache, omdbFailureCache, omdbQuotaCache).catch(
				() => EMPTY_OMDB_DATA
			)
		: Promise.resolve(EMPTY_OMDB_DATA);
	const artwork = resolveMediaArtwork(details, override, (tvDetails ?? details).backdrop_path);

	return {
		item: {
			...toMediaDetails(tvDetails ?? details, creativeWorkType),
			backdrop: artwork.backdrop
		},
		recommendations: details.recommendations.results
			.filter((item) => !item.adult)
			.map((item) => toMediaSummary(item, creativeWorkType)),
		cast: details.credits.cast.filter((person) => !person.adult).map(toCastMember),
		mainCrew: toMainCrew(details),
		mainCrewRole: creativeWorkType === 'movie' ? ('director' as const) : ('creator' as const),
		backdrops: toBackdropGallery(details),
		logo: artwork.logo,
		artworkRevision: artwork.artworkRevision,
		seasons: (tvDetails?.seasons ?? []).map(toTvSeason),
		nextEpisode: toTvEpisode(tvDetails?.next_episode_to_air),
		lastEpisode: toTvEpisode(tvDetails?.last_episode_to_air),
		network: tvDetails?.networks?.[0]?.name ?? null,
		imdb_id: details.external_ids.imdb_id ?? null,
		externalRatings,
		trailer_url: getTrailerUrl(details.videos.results),
		videos: toMediaVideos(details.videos.results),
		streaming: region ? toStreamingAvailability(details['watch/providers'], region) : null
	};
}

export async function getMediaVideosPage(
	tmdbId: number,
	creativeWorkType: SupportedCreativeWorkType
) {
	const [{ details, tvDetails }, override] = await Promise.all([
		getPageSource(tmdbId, creativeWorkType),
		getMediaArtworkOverride(creativeWorkType, tmdbId)
	]);
	const artwork = resolveMediaArtwork(details, override, (tvDetails ?? details).backdrop_path);

	return {
		item: {
			...toMediaDetails(tvDetails ?? details, creativeWorkType),
			backdrop: artwork.backdrop
		},
		seasons: (tvDetails?.seasons ?? []).map(toTvSeason),
		videos: toMediaVideos(details.videos.results)
	};
}

async function loadHomePage(
	mediaCache: ReturnType<typeof getPublicDataCache>,
	omdbCache: ReturnType<typeof getPersistentPublicDataCache>,
	omdbFailureCache: ReturnType<typeof getPublicDataCache>,
	omdbQuotaCache: ReturnType<typeof getPublicDataCache>,
	signal: AbortSignal
) {
	let degraded = false;
	const empty = {
		topRated: [] as MediaFeature[],
		currentlyInTheaters: [] as MediaSummary[]
	};
	if (!env.TMDB_ACCESS_TOKEN && !env.TMDB_API_KEY) return { ...empty, degraded: true };

	const [theatersResult, topRatedResult] = await Promise.allSettled([
		getTmdbJson<Awaited<ReturnType<TMDB['movie_lists']['now_playing']>>>(
			'movie/now_playing',
			{ page: 1 },
			signal
		),
		getTopRatedMedia(signal)
	]);

	const currentlyInTheaters =
		theatersResult.status === 'fulfilled'
			? theatersResult.value.results
					.map((item) => toMediaSummary(item, 'movie'))
					.filter((item) => item.poster)
			: [];
	if (theatersResult.status === 'rejected') {
		degraded = true;
		console.warn('Could not load homepage theaters from TMDB', theatersResult.reason);
	}
	if (topRatedResult.status === 'rejected') {
		degraded = true;
		console.warn('Could not load top-rated media from Contrail', topRatedResult.reason);
	}
	const topRatedCandidates = topRatedResult.status === 'fulfilled' ? topRatedResult.value : [];
	const topRated = (
		await Promise.all(
			topRatedCandidates.slice(0, 20).map(async ({ tmdbId, creativeWorkType }) => {
				try {
					// The 30-day scores choose/order titles, but the displayed rating
					// must use the same all-time summary as the title's own page.
					const [details, override, ratingSummary] = await Promise.all([
						getMediaSource(tmdbId, creativeWorkType, mediaCache, signal),
						getMediaArtworkOverride(creativeWorkType, tmdbId),
						getMediaRatingSummary(tmdbId, creativeWorkType, false, signal).catch((cause) => {
							degraded = true;
							console.warn(
								`Could not load homepage rating for ${creativeWorkType} ${tmdbId}`,
								cause
							);
							return { score: null, count: 0, histogram: null };
						})
					]);
					const artwork = resolveMediaArtwork(details, override);
					const item = {
						...toMediaDetails(details, creativeWorkType),
						backdrop: artwork.backdrop
					};
					if (!item.backdrop) return null;

					const imdbId = details.external_ids.imdb_id ?? null;
					const omdb = imdbId
						? await withTimeout(
								'Homepage external ratings',
								2_000,
								() => getRatings(imdbId, omdbCache, omdbFailureCache, omdbQuotaCache, signal),
								signal
							).catch(() => {
								degraded = true;
								return EMPTY_OMDB_DATA;
							})
						: EMPTY_OMDB_DATA;
					if (omdb.degraded) degraded = true;
					return {
						item,
						logo: artwork.logo,
						popfeedScore: ratingSummary.score,
						popfeedRatingCount: ratingSummary.count,
						imdbId,
						imdbVotes: omdb.imdbVotes,
						ratings: omdb.ratings
					} satisfies MediaFeature;
				} catch (cause) {
					if (cause instanceof TMDBError && cause.http_status_code === 404) return null;
					degraded = true;
					console.warn(`Could not load top-rated ${creativeWorkType} ${tmdbId} from TMDB`, cause);
					return null;
				}
			})
		)
	).filter((feature) => feature !== null);

	return { topRated, currentlyInTheaters, degraded };
}

export async function getHomePage() {
	const standardCache = getPublicDataCache(DISCOVERY_TTL);
	const cache: typeof standardCache = {
		get: standardCache.get,
		set(key, value) {
			const page = value as Awaited<ReturnType<typeof loadHomePage>>;
			// A timeout/partial result must not hide healthy data for six hours.
			const ttl =
				page.degraded || !(page.topRated.length || page.currentlyInTheaters.length)
					? 60
					: DISCOVERY_TTL;
			return getPublicDataCache(ttl).set(key, value);
		}
	};
	const mediaCache = getPublicDataCache(MEDIA_DATA_TTL);
	const omdbCache = getPersistentPublicDataCache(OMDB_DATA_TTL);
	const omdbFailureCache = getPublicDataCache(OMDB_TRANSIENT_FAILURE_TTL);
	const omdbQuotaCache = getPublicDataCache(getOmdbQuotaFailureTtl());
	const artworkRevision = await getMediaArtworkRevision();
	return cachePublicData(cache, `tmdb:home:v12:${artworkRevision}`, async () => {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(new DeadlineError('Homepage')), 8_000);
		try {
			return await loadHomePage(
				mediaCache,
				omdbCache,
				omdbFailureCache,
				omdbQuotaCache,
				controller.signal
			);
		} catch (cause) {
			controller.abort(cause);
			console.warn('Homepage enrichment unavailable', cause);
			return { topRated: [], currentlyInTheaters: [], degraded: true };
		} finally {
			clearTimeout(timer);
		}
	});
}

export function searchMedia(query: string, signal?: AbortSignal): Promise<MediaSummary[]> {
	const normalizedQuery = query.trim();
	const cache = getPublicDataCache(SEARCH_TTL);

	return cachePublicData(
		cache,
		`tmdb:search:v3:${normalizedQuery.toLocaleLowerCase('en-US')}`,
		async () => {
			const response = await getTmdbJson<{ results: MultiSearchResultItem[] }>(
				'search/multi',
				{
					query: normalizedQuery,
					include_adult: 'false',
					page: 1
				},
				signal
			);
			if (!rows(response?.results)) invalidResponse();

			return response.results
				.flatMap((result) => {
					if ((result.media_type !== 'movie' && result.media_type !== 'tv') || result.adult)
						return [];
					const date = 'release_date' in result ? result.release_date : result.first_air_date;
					return [
						{
							...toMediaSummary(result, fromTmdbMediaType(result.media_type)),
							year: optionalDate(date)?.slice(0, 4) ?? null
						}
					];
				})
				.filter((item) => item.poster)
				.slice(0, 12);
		}
	);
}

type TitleSearchResponse = {
	results: Array<{
		id: number;
		title?: string;
		name?: string;
		original_title?: string;
		original_name?: string;
		release_date?: string;
		first_air_date?: string;
		poster_path?: string | null;
	}>;
};

/** TMDB search and alternative titles for the Letterboxd matcher, cached for a week. */
export function tmdbTitleSearch(): TitleSearch {
	const cache = getPublicDataCache(WEEK);
	return {
		async search(kind, query, year, anyRelease = false) {
			const path = kind === 'movie' ? 'movie' : 'tv';
			const filter =
				kind === 'tv_show' ? 'first_air_date_year' : anyRelease ? 'year' : 'primary_release_year';
			const response = await cachePublicData(
				cache,
				`tmdb:title-search:v2:${path}:${query.toLocaleLowerCase('en-US')}:${year ? `${filter}=${year}` : ''}`,
				() =>
					getTmdbJson<TitleSearchResponse>(`search/${path}`, {
						query,
						include_adult: 'false',
						page: 1,
						...(year ? { [filter]: year } : {})
					})
			);
			return response.results.flatMap((result) => {
				const title = result.title ?? result.name;
				if (!title) return [];
				const originalTitle = result.original_title ?? result.original_name;
				const date = result.release_date ?? result.first_air_date;
				return [
					{
						id: result.id,
						title,
						...(originalTitle ? { originalTitle } : {}),
						...(date ? { date } : {}),
						posterPath: result.poster_path ?? null
					}
				];
			});
		},
		async alternativeTitles(kind, id) {
			const path = kind === 'movie' ? 'movie' : 'tv';
			const response = await cachePublicData(
				cache,
				`tmdb:alternative-titles:v1:${path}:${id}`,
				() =>
					getTmdbJson<{ titles?: { title?: string }[]; results?: { title?: string }[] }>(
						`${path}/${id}/alternative_titles`
					)
			);
			return (response.titles ?? response.results ?? []).flatMap((entry) =>
				entry.title ? [entry.title] : []
			);
		}
	};
}

/**
 * Finds the TMDB movie (or, failing that, TV show) for a title and year as
 * Letterboxd exports them. See `findTitle`.
 */
export async function findTitleByName(title: string, year: number | null) {
	const match = await findTitle(tmdbTitleSearch(), title, year);
	if (!match) return null;
	return { ...match, poster: toTmdbImage(match.posterPath) };
}

export async function getDetails(
	tmdbId: number,
	creativeWorkType: SupportedCreativeWorkType
): Promise<MediaDetails> {
	const cache = getPublicDataCache(MEDIA_DATA_TTL);
	const [details, override] = await Promise.all([
		getMediaSource(tmdbId, creativeWorkType, cache),
		getMediaArtworkOverride(creativeWorkType, tmdbId)
	]);
	const artwork = resolveMediaArtwork(details, override);
	return { ...toMediaDetails(details, creativeWorkType), backdrop: artwork.backdrop };
}

export async function getMediaHeader(tmdbId: number, creativeWorkType: SupportedCreativeWorkType) {
	const cache = getPublicDataCache(MEDIA_DATA_TTL);
	const [details, override] = await Promise.all([
		getMediaSource(tmdbId, creativeWorkType, cache),
		getMediaArtworkOverride(creativeWorkType, tmdbId)
	]);
	const artwork = resolveMediaArtwork(details, override);
	return {
		item: { ...toMediaDetails(details, creativeWorkType), backdrop: artwork.backdrop },
		logo: artwork.logo,
		artworkRevision: artwork.artworkRevision
	};
}

export async function getMediaOpenGraph(
	tmdbId: number,
	creativeWorkType: SupportedCreativeWorkType,
	knownOverride?: MediaArtworkOverride | null
) {
	const cache = getPublicDataCache(MEDIA_DATA_TTL);
	const [details, override] = await Promise.all([
		getMediaSource(tmdbId, creativeWorkType, cache),
		knownOverride === undefined ? getMediaArtworkOverride(creativeWorkType, tmdbId) : knownOverride
	]);
	const artwork = resolveMediaArtwork(details, override);
	const imdbId = details.external_ids.imdb_id ?? null;
	const [omdb, popfeed] = await Promise.all([
		imdbId ? getRatings(imdbId) : Promise.resolve(EMPTY_OMDB_DATA),
		getMediaRatingSummary(tmdbId, creativeWorkType).catch((cause) => {
			console.error(`Could not load Open Graph rating for ${creativeWorkType} ${tmdbId}`, cause);
			return { score: null, count: 0, histogram: null };
		})
	]);

	return {
		item: { ...toMediaDetails(details, creativeWorkType), backdrop: artwork.backdrop },
		logo: artwork.logo,
		popfeedScore: popfeed.score,
		ratings: omdb.ratings
	};
}

export async function getMediaArtworkEditor(
	tmdbId: number,
	creativeWorkType: SupportedCreativeWorkType
) {
	const cache = getPublicDataCache(MEDIA_DATA_TTL);
	const [details, override] = await Promise.all([
		getMediaSource(tmdbId, creativeWorkType, cache),
		getMediaArtworkOverride(creativeWorkType, tmdbId)
	]);
	const artwork = resolveMediaArtwork(details, override);
	const defaultLogo = getTitleLogo(details);

	return {
		item: { ...toMediaDetails(details, creativeWorkType), backdrop: artwork.backdrop },
		logo: artwork.logo,
		backdrops: artwork.backdrops,
		logos: artwork.logos,
		defaultBackdropPath: details.backdrop_path ?? null,
		defaultLogoPath: defaultLogo?.path ?? null,
		backdropOverridePath: artwork.backdropOverridePath,
		logoOverridePath: artwork.logoOverridePath,
		updatedBy: override?.updatedBy ?? null,
		updatedAt: override?.updatedAt ?? null
	};
}

export async function getTvSeasonPage(tmdbId: number, seasonNumber: number) {
	const cache = getPublicDataCache(TV_SCHEDULE_TTL);
	const [{ tvDetails: show, details: mediaDetails }, seasonSource, override] = await Promise.all([
		getPageSource(tmdbId, 'tv_show'),
		catalogRead(cache, `tmdb:tv-season:v3:${tmdbId}:${seasonNumber}`, async (deadline) => {
			const season = await getTmdbJson<TVSeasonDetailsWithAppends<typeof TV_SEASON_APPENDS>>(
				`tv/${tmdbId}/season/${seasonNumber}`,
				{ append_to_response: TV_SEASON_APPENDS.join(',') },
				deadline
			);
			if (
				season?.season_number !== seasonNumber ||
				!rows(season.episodes) ||
				!rows(season.videos?.results)
			)
				invalidResponse();
			// Guest stars and crew of every episode are never shown.
			return {
				...pick(season, ['id', 'name', 'overview', 'season_number', 'air_date', 'poster_path']),
				episodes: season.episodes.map((episode) => compactEpisode(episode)),
				videos: {
					results: season.videos.results.map((video) =>
						pick(video, ['id', 'key', 'name', 'site', 'type', 'official', 'published_at'])
					)
				}
			} as unknown as typeof season;
		}),
		getMediaArtworkOverride('tv_show', tmdbId)
	]);
	if (!show) invalidResponse();
	const artwork = resolveMediaArtwork(mediaDetails, override, show.backdrop_path);
	const seasons = (show.seasons ?? []).map(toTvSeason);
	const navigableSeasons = seasons
		.filter((season) => season.seasonNumber > 0)
		.sort((left, right) => left.seasonNumber - right.seasonNumber);
	const navigationIndex = navigableSeasons.findIndex(
		(season) => season.seasonNumber === seasonNumber
	);
	const season: TvSeasonSummary = {
		id: seasonSource.id,
		name: seasonSource.name,
		overview: seasonSource.overview ?? '',
		seasonNumber: seasonSource.season_number,
		episodeCount: seasonSource.episodes.length,
		airDate: optionalDate(seasonSource.air_date),
		poster: toTmdbImage(seasonSource.poster_path)
	};

	return {
		show: { ...toMediaDetails(show, 'tv_show'), backdrop: artwork.backdrop },
		logo: artwork.logo,
		season,
		episodes: seasonSource.episodes.flatMap((source) => {
			const episode = toTvEpisode(source);
			return episode ? [episode] : [];
		}),
		previousSeason: navigationIndex > 0 ? navigableSeasons[navigationIndex - 1] : null,
		nextSeason:
			navigationIndex >= 0 && navigationIndex < navigableSeasons.length - 1
				? navigableSeasons[navigationIndex + 1]
				: null,
		network: show.networks?.[0]?.name ?? null,
		trailer_url: getTrailerUrl(seasonSource.videos.results)
	};
}

function toRecordDate(value: string | null | undefined) {
	if (!value) return undefined;
	const date = new Date(`${value}T00:00:00.000Z`);
	return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export async function getReviewRecordMetadata(
	tmdbId: number,
	creativeWorkType: SupportedCreativeWorkType
) {
	const cache = getPublicDataCache(MEDIA_DATA_TTL);
	const [details, override] = await Promise.all([
		getMediaSource(tmdbId, creativeWorkType, cache),
		getMediaArtworkOverride(creativeWorkType, tmdbId)
	]);
	const artwork = resolveMediaArtwork(details, override);
	const summary = toMediaSummary(details, creativeWorkType);

	let releaseDate: string | undefined;
	let mainCredit: string | undefined;
	let mainCreditRole: 'director' | 'network' | 'creator' | 'studio' | undefined;

	if ('release_date' in details) {
		releaseDate = toRecordDate(details.release_date);
		const director = details.credits.crew.find(
			(credit) => credit.job === 'Director' && !credit.adult
		);
		const studio = details.production_companies?.[0];
		mainCredit = director?.name ?? studio?.name;
		mainCreditRole = director ? 'director' : studio ? 'studio' : undefined;
	} else {
		releaseDate = toRecordDate(details.first_air_date);
		const network = details.networks?.[0];
		const creator = details.created_by?.[0];
		mainCredit = network?.name ?? creator?.name;
		mainCreditRole = network ? 'network' : creator ? 'creator' : undefined;
	}

	return {
		title: summary.title,
		backdrop: artwork.backdrop,
		genres: details.genres.map((genre) => genre.name),
		imdbId: details.external_ids.imdb_id ?? undefined,
		releaseDate,
		mainCredit,
		mainCreditRole
	};
}

const MIX_CONCURRENCY = 6;

/** Loads each pick with its recommendations. Unknown ids are dropped quietly. */
export async function getMixSources(picks: readonly MediaIdentity[]) {
	const cache = getPublicDataCache(MEDIA_DATA_TTL);
	const sources: MixSource[] = [];
	let unavailable = false;

	// Titles share the weekly media cache; batches keep cold loads within the
	// Worker's simultaneous-connection limit so request deadlines stay meaningful.
	for (let start = 0; start < picks.length; start += MIX_CONCURRENCY) {
		const batch = picks.slice(start, start + MIX_CONCURRENCY);
		const settled = await Promise.allSettled(
			batch.map((pick) => getMediaSource(pick.tmdbId, pick.creativeWorkType, cache))
		);
		settled.forEach((result, index) => {
			const { creativeWorkType, tmdbId } = batch[index];
			if (result.status === 'rejected') {
				if (result.reason instanceof TMDBError && result.reason.http_status_code === 404) return;
				unavailable = true;
				console.warn(`Could not load mix pick ${creativeWorkType} ${tmdbId}`, result.reason);
				return;
			}
			sources.push({
				pick: toMediaSummary(result.value, creativeWorkType),
				recommendations: result.value.recommendations.results
					.filter((item) => !item.adult)
					.map((item) => ({
						...toMediaSummary(item, creativeWorkType),
						voteCount: item.vote_count
					}))
			});
		});
	}

	return { sources, unavailable };
}

function creditRelevanceScore(credit: RankedCredit) {
	// Weight votes by billing or episode count, not current popularity.
	const weight =
		credit.creativeWorkType === 'tv_show'
			? Math.sqrt(Math.min(Math.max(credit.episodeCount ?? 1, 1), 10))
			: 1 / Math.sqrt(Math.max(credit.order + 1, 1));
	return credit.voteCount * weight;
}

function compareCredits(left: RankedCredit, right: RankedCredit) {
	return (
		creditRelevanceScore(right) - creditRelevanceScore(left) ||
		right.voteCount - left.voteCount ||
		right.popularity - left.popularity
	);
}

export function getPersonPage(personId: number) {
	const cache = getPublicDataCache(MEDIA_DATA_TTL);
	return catalogRead(cache, `tmdb:person:v6:${personId}`, async (deadline) => {
		const person = await getTmdbJson<PersonDetailsWithAppends<typeof PERSON_APPENDS>>(
			`person/${personId}`,
			{ append_to_response: PERSON_APPENDS.join(',') },
			deadline
		);
		if (person?.id !== personId) invalidResponse();
		if (person.adult) throw adultNotFound();
		if (
			typeof person.name !== 'string' ||
			!rows(person.combined_credits?.cast) ||
			!rows(person.combined_credits?.crew)
		)
			invalidResponse();
		const seen = new Set<string>();

		return {
			personDetails: toPersonDetails(person),
			// Directors and creators get their films too, so the film page can link them here.
			combinedCredits: [
				...person.combined_credits.cast,
				...person.combined_credits.crew.filter(
					(credit) => credit.job === 'Director' || credit.job === 'Creator'
				)
			]
				.filter((credit) => !credit.adult && credit.poster_path)
				.map(toMediaCredit)
				.sort(compareCredits)
				.filter((credit) => {
					const key = mediaKey(credit);
					if (seen.has(key)) return false;
					seen.add(key);
					return true;
				})
				// Ranking inputs are not shown: keep them out of every page's serialized data.
				.map(({ tmdbId, creativeWorkType, title, poster }): MediaCredit => ({
					tmdbId,
					creativeWorkType,
					title,
					poster
				}))
		};
	});
}

export { TMDBError };
