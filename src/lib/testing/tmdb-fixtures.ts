/**
 * Deterministic, synthetic TMDB responses in the provider's real shape and at
 * realistic sizes, for offline cost and parity tests. No real titles or people.
 */
function random(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const WORDS =
	'night river glass paper silent hollow bright distant winter summer iron velvet broken golden last first hidden open quiet burning'.split(
		' '
	);

export type FixtureSize = {
	cast: number;
	crew: number;
	videos: number;
	regions: number;
	backdrops: number;
	logos: number;
	posters: number;
};

/** A widely seen title, and an ordinary catalog title. */
export const POPULAR: FixtureSize = {
	cast: 90,
	crew: 250,
	videos: 45,
	regions: 70,
	backdrops: 45,
	logos: 20,
	posters: 60
};
export const MODEST: FixtureSize = {
	cast: 25,
	crew: 60,
	videos: 8,
	regions: 40,
	backdrops: 12,
	logos: 4,
	posters: 15
};

function tools(seed: number) {
	const next = random(seed);
	const int = (max: number) => Math.floor(next() * max);
	const words = (count: number) =>
		Array.from({ length: count }, () => WORDS[int(WORDS.length)]).join(' ');
	const path = (extension = 'jpg') =>
		`/${Array.from({ length: 27 }, () => 'abcdefghijklmnopqrstuvwxyzABCDEFGH0123456789'[int(44)]).join('')}.${extension}`;
	const hex = () => Array.from({ length: 24 }, () => '0123456789abcdef'[int(16)]).join('');
	const date = () =>
		`${1970 + int(55)}-${String(1 + int(12)).padStart(2, '0')}-${String(1 + int(28)).padStart(2, '0')}`;
	const list = <T>(length: number, make: (index: number) => T) =>
		Array.from({ length }, (_, i) => make(i));
	return { next, int, words, path, hex, date, list };
}

function appends(t: ReturnType<typeof tools>, size: FixtureSize, tv: boolean) {
	const person = () => ({
		adult: false,
		gender: t.int(3),
		id: 1000 + t.int(4_000_000),
		known_for_department: 'Acting',
		name: t.words(2),
		original_name: t.words(2),
		popularity: Number((t.next() * 40).toFixed(4)),
		profile_path: t.next() < 0.7 ? t.path() : null
	});
	const image = (language: string | null, width: number, height: number, extension = 'jpg') => ({
		aspect_ratio: Number((width / height).toFixed(3)),
		height,
		iso_3166_1: language ? 'US' : null,
		iso_639_1: language,
		file_path: t.path(extension),
		vote_average: Number((t.next() * 10).toFixed(3)),
		vote_count: t.int(40),
		width
	});
	const provider = (index: number) => ({
		logo_path: t.path(),
		provider_id: 2 + t.int(1900),
		provider_name: t.words(2),
		display_priority: index + t.int(40)
	});
	const jobs = ['Director', 'Producer', 'Editor', 'Writer', 'Sound Mixer', 'Stunts', 'Gaffer'];
	return {
		credits: {
			cast: t.list(size.cast, (order) => ({
				...person(),
				...(tv ? {} : { cast_id: order + 1 }),
				character: t.words(2),
				credit_id: t.hex(),
				order
			})),
			crew: t.list(size.crew, (index) => ({
				...person(),
				credit_id: t.hex(),
				department: 'Production',
				job: index < 2 ? 'Director' : jobs[1 + t.int(jobs.length - 1)]
			}))
		},
		recommendations: {
			page: 1,
			results: t.list(21, () => ({
				adult: false,
				backdrop_path: t.path(),
				id: 1 + t.int(1_200_000),
				...(tv
					? { name: t.words(3), original_name: t.words(3), first_air_date: t.date() }
					: {
							title: t.words(3),
							original_title: t.words(3),
							release_date: t.date(),
							video: false
						}),
				overview: t.words(55),
				poster_path: t.path(),
				media_type: tv ? 'tv' : 'movie',
				original_language: 'en',
				genre_ids: [18, 53, 80],
				popularity: Number((t.next() * 90).toFixed(4)),
				vote_average: Number((t.next() * 10).toFixed(3)),
				vote_count: t.int(20_000)
			})),
			total_pages: 2,
			total_results: 40
		},
		external_ids: {
			imdb_id: null,
			wikidata_id: `Q${t.int(900_000)}`,
			facebook_id: t.words(1),
			instagram_id: t.words(1),
			twitter_id: t.words(1)
		},
		videos: {
			results: t.list(size.videos, (index) => ({
				iso_639_1: 'en',
				iso_3166_1: 'US',
				name: t.words(5),
				key: `${t.hex().slice(0, 11)}`,
				site: index % 9 === 8 ? 'Vimeo' : 'YouTube',
				size: 1080,
				type: ['Trailer', 'Teaser', 'Clip', 'Featurette', 'Behind the Scenes'][t.int(5)],
				official: t.next() < 0.8,
				published_at: `${t.date()}T16:00:00.000Z`,
				id: t.hex()
			}))
		},
		'watch/providers': {
			results: Object.fromEntries(
				t.list(size.regions, (index) => [
					`${String.fromCharCode(65 + (index % 26))}${String.fromCharCode(65 + Math.floor(index / 26))}`,
					{
						link: `https://www.themoviedb.org/${tv ? 'tv' : 'movie'}/1/watch?locale=${index}`,
						flatrate: t.list(3, provider),
						rent: t.list(6, provider),
						buy: t.list(7, provider)
					}
				])
			)
		},
		images: {
			backdrops: t.list(size.backdrops, (index) => image(index % 3 ? null : 'en', 3840, 2160)),
			logos: t.list(size.logos, (index) => image(index % 4 ? 'en' : null, 1200, 380, 'png')),
			posters: t.list(size.posters, () => image('en', 2000, 3000))
		}
	};
}

function core(t: ReturnType<typeof tools>, id: number) {
	return {
		adult: false,
		backdrop_path: t.path(),
		genres: [
			{ id: 18, name: 'Drama' },
			{ id: 53, name: 'Thriller' },
			{ id: 80, name: 'Crime' },
			{ id: 9648, name: 'Mystery' }
		],
		homepage: 'https://example.invalid/title',
		id,
		origin_country: ['US'],
		original_language: 'en',
		overview: t.words(70),
		popularity: 61.2,
		poster_path: t.path(),
		production_companies: t.list(4, (index) => ({
			id: 10 + index,
			logo_path: t.path('png'),
			name: t.words(2),
			origin_country: 'US'
		})),
		production_countries: [{ iso_3166_1: 'US', name: 'United States of America' }],
		spoken_languages: [{ english_name: 'English', iso_639_1: 'en', name: 'English' }],
		tagline: t.words(6),
		vote_average: 7.812,
		vote_count: 14_203
	};
}

export function movieFixture(id: number, size: FixtureSize = POPULAR) {
	const t = tools(id);
	return {
		...core(t, id),
		belongs_to_collection: null,
		budget: 63_000_000,
		imdb_id: null,
		original_title: 'The Glass River',
		release_date: '1999-10-15',
		revenue: 100_853_753,
		runtime: 139,
		status: 'Released',
		title: 'The Glass River',
		video: false,
		...appends(t, size, false)
	};
}

function episode(t: ReturnType<typeof tools>, showId: number, season: number, number: number) {
	return {
		id: 60_000 + season * 100 + number,
		name: t.words(3),
		overview: t.words(45),
		vote_average: 8.1,
		vote_count: 120,
		air_date: `20${String(10 + season).padStart(2, '0')}-03-${String(1 + number).padStart(2, '0')}`,
		episode_number: number,
		episode_type: 'standard',
		production_code: '',
		runtime: 47,
		season_number: season,
		show_id: showId,
		still_path: t.path()
	};
}

export function showFixture(id: number, size: FixtureSize = POPULAR) {
	const t = tools(id);
	return {
		...core(t, id),
		created_by: t.list(2, (index) => ({
			id: 500 + index,
			credit_id: t.hex(),
			name: t.words(2),
			original_name: t.words(2),
			gender: 2,
			profile_path: t.path()
		})),
		episode_run_time: [],
		first_air_date: '2011-04-17',
		in_production: false,
		languages: ['en'],
		last_air_date: '2019-05-19',
		last_episode_to_air: episode(t, id, 8, 6),
		name: 'Hollow Winter',
		next_episode_to_air: null,
		networks: [{ id: 49, logo_path: t.path('png'), name: 'Example Network', origin_country: 'US' }],
		number_of_episodes: 73,
		number_of_seasons: 8,
		original_name: 'Hollow Winter',
		seasons: t.list(9, (index) => ({
			air_date: `20${String(10 + index).padStart(2, '0')}-04-17`,
			episode_count: index ? 10 : 30,
			id: 3600 + index,
			name: index ? `Season ${index}` : 'Specials',
			overview: t.words(40),
			poster_path: t.path(),
			season_number: index,
			vote_average: 8.2
		})),
		status: 'Ended',
		type: 'Scripted',
		...appends(t, size, true)
	};
}

export function seasonFixture(showId: number, seasonNumber: number, episodes = 22) {
	const t = tools(showId * 31 + seasonNumber);
	const person = (extra: object) => ({
		adult: false,
		gender: 2,
		id: 1000 + t.int(4_000_000),
		known_for_department: 'Acting',
		name: t.words(2),
		original_name: t.words(2),
		popularity: Number((t.next() * 20).toFixed(4)),
		profile_path: t.next() < 0.7 ? t.path() : null,
		credit_id: t.hex(),
		...extra
	});
	return {
		_id: t.hex(),
		air_date: '2012-04-01',
		episodes: t.list(episodes, (index) => ({
			...episode(t, showId, seasonNumber, index + 1),
			crew: t.list(8, () => person({ department: 'Directing', job: 'Director' })),
			guest_stars: t.list(18, (order) => person({ character: t.words(2), order }))
		})),
		name: `Season ${seasonNumber}`,
		networks: [{ id: 49, logo_path: t.path('png'), name: 'Example Network', origin_country: 'US' }],
		overview: t.words(50),
		id: 3600 + seasonNumber,
		poster_path: t.path(),
		season_number: seasonNumber,
		vote_average: 8.3,
		videos: {
			results: t.list(10, (index) => ({
				iso_639_1: 'en',
				iso_3166_1: 'US',
				name: t.words(5),
				key: t.hex().slice(0, 11),
				site: 'YouTube',
				size: 1080,
				type: index % 2 ? 'Trailer' : 'Teaser',
				official: index % 3 === 0,
				published_at: `${t.date()}T16:00:00.000Z`,
				id: t.hex()
			}))
		}
	};
}

export function personFixture(id: number, cast = 180, crew = 60) {
	const t = tools(id);
	const credit = (index: number) => {
		const tv = index % 3 === 0;
		return {
			adult: index % 41 === 40,
			backdrop_path: t.path(),
			genre_ids: [18, 35],
			// Some titles appear in several credits.
			id: 1 + t.int(400),
			original_language: 'en',
			overview: t.words(50),
			popularity: Number((t.next() * 60).toFixed(4)),
			poster_path: index % 9 === 8 ? null : t.path(),
			vote_average: Number((t.next() * 10).toFixed(3)),
			vote_count: t.int(15_000),
			credit_id: t.hex(),
			media_type: tv ? 'tv' : 'movie',
			...(tv
				? {
						name: t.words(3),
						original_name: t.words(3),
						first_air_date: t.date(),
						origin_country: ['US'],
						episode_count: 1 + t.int(60)
					}
				: {
						title: t.words(3),
						original_title: t.words(3),
						release_date: t.date(),
						video: false
					})
		};
	};
	return {
		adult: false,
		also_known_as: t.list(6, () => t.words(2)),
		biography: t.words(260),
		birthday: '1963-12-18',
		deathday: null,
		gender: 2,
		homepage: null,
		id,
		imdb_id: null,
		known_for_department: 'Acting',
		name: 'Quiet Iron',
		place_of_birth: 'Example, USA',
		popularity: 31.4,
		profile_path: t.path(),
		combined_credits: {
			cast: t.list(cast, (index) => ({
				...credit(index),
				character: t.words(2),
				...(index % 3 === 0 ? {} : { order: t.int(30) })
			})),
			crew: t.list(crew, (index) => ({
				...credit(index),
				department: index % 4 ? 'Production' : 'Directing',
				job: index % 4 ? 'Producer' : 'Director'
			}))
		}
	};
}
