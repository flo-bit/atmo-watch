import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installTestCache } from './testing/cache';

const scope = vi.hoisted(() => ({ locals: {} }));
vi.mock('$app/server', () => ({ getRequestEvent: () => scope }));
vi.mock('$env/dynamic/private', () => ({ env: { TMDB_ACCESS_TOKEN: 'synthetic' } }));
vi.mock('$lib/media-curation.server', () => ({ getMediaArtworkOverride: async () => null }));
vi.mock('$lib/reviews.server', () => ({}));
vi.mock('@svelte-atproto/oauth/server/stores/cloudflare', () => ({ cloudflareKV: vi.fn() }));
vi.mock('$lib/community.server', () => ({ getMediaCommunity: vi.fn() }));
vi.mock('$lib/media-friends.server', () => ({}));
vi.mock('$lib/server/movie-mentions', () => ({}));
vi.mock('$lib/server/timing', () => ({ timed: (_label: string, run: () => unknown) => run() }));
import { getDetails, getStreamingMediaPage, getTvSeasonPage, getPersonPage } from './tmdb.server';
import { load as title } from '../routes/[kind]/[id]/+page.server';
import { load as cast } from '../routes/cast/[id]/+page.server';
import { GET as search } from '../routes/api/search/+server';

function media(id: number) {
	return {
		id,
		title: 'Movie',
		release_date: '2020-01-01',
		adult: false,
		genres: [],
		images: { backdrops: [], logos: [] },
		credits: { cast: [], crew: [] },
		external_ids: {},
		recommendations: { results: [] },
		videos: { results: [] },
		'watch/providers': { results: { DE: { link: 'de' }, US: { link: 'us' } } }
	};
}
function show(id: number) {
	const { title, release_date, ...rest } = media(id);
	return {
		...rest,
		name: title,
		first_air_date: release_date,
		episode_run_time: [],
		seasons: [],
		number_of_episodes: 1
	};
}
const fetcher = vi.fn();
const stall = () => new Response(new ReadableStream({ start() {} }));
const event = (kind: string, id: number) => {
	const url = new URL(`https://test.invalid/${kind}/${id}?q=example`);
	return { params: { kind, id: String(id) }, request: new Request(url), url, setHeaders: vi.fn() };
};

beforeEach(() => {
	scope.locals = {};
	vi.useFakeTimers();
	installTestCache();
	vi.stubGlobal('fetch', fetcher.mockReset());
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it('coalesces six concurrent detail misses within one request, never across requests', async () => {
	fetcher.mockImplementation(() => Response.json(media(10)));
	const first = Promise.all(Array.from({ length: 6 }, () => getDetails(10, 'movie')));
	scope.locals = {};
	const second = getDetails(10, 'movie');
	await Promise.all([first, second]);
	expect(fetcher).toHaveBeenCalledTimes(2);
	await getDetails(10, 'movie');
	expect(fetcher).toHaveBeenCalledTimes(2);
});

it('expires only confirmed misses quickly; retries 429, 5xx and malformed success immediately', async () => {
	fetcher
		.mockImplementationOnce(() => new Response('', { status: 404 }))
		.mockImplementation(() => Response.json(media(11)));
	for (let i = 0; i < 2; i++)
		await expect(getDetails(11, 'movie')).rejects.toMatchObject({ http_status_code: 404 });
	expect(fetcher).toHaveBeenCalledTimes(1);
	await vi.advanceTimersByTimeAsync(120_000);
	expect((await getDetails(11, 'movie')).tmdbId).toBe(11);
	for (const status of [429, 503, 200]) {
		fetcher
			.mockImplementationOnce(() => Response.json({}, { status }))
			.mockImplementationOnce(() => Response.json(media(status)));
		await expect(getDetails(status, 'movie')).rejects.toThrow();
		expect((await getDetails(status, 'movie')).tmdbId).toBe(status);
	}
});

it('reuses cold TV details for three hours; bounds a stalled refresh and recovers without mixing regions', async () => {
	fetcher.mockImplementation(() => Response.json(show(12)));
	expect((await getStreamingMediaPage(12, 'tv_show', 'DE')).streaming?.link).toBe('de');
	await vi.advanceTimersByTimeAsync(10_799_999);
	expect((await getStreamingMediaPage(12, 'tv_show', 'US')).streaming?.link).toBe('us');
	expect(fetcher).toHaveBeenCalledTimes(1);
	await vi.advanceTimersByTimeAsync(1);
	fetcher.mockImplementationOnce(stall);
	const pending = getStreamingMediaPage(12, 'tv_show', null);
	await vi.advanceTimersByTimeAsync(1000);
	expect((await pending).item.numberOfEpisodes).toBe(1);
	expect(fetcher.mock.calls[1][1].signal.aborted).toBe(true);
	fetcher.mockImplementationOnce(() => Response.json({ ...show(12), number_of_episodes: 2 }));
	expect((await getStreamingMediaPage(12, 'tv_show', null)).item.numberOfEpisodes).toBe(2);
	expect(fetcher).toHaveBeenCalledTimes(3);
});

it('coalesces expired schedule refreshes in one request without retaining a failed refresh', async () => {
	fetcher.mockImplementationOnce(() => Response.json(show(42)));
	await getStreamingMediaPage(42, 'tv_show', null);
	await vi.advanceTimersByTimeAsync(10_800_000);
	fetcher.mockImplementation(() => new Response('', { status: 429 }));
	const pages = await Promise.all(
		Array.from({ length: 6 }, () => getStreamingMediaPage(42, 'tv_show', null))
	);
	expect(fetcher).toHaveBeenCalledTimes(2);
	expect(pages.every((page) => page.item.numberOfEpisodes === 1)).toBe(true);
	fetcher.mockImplementationOnce(() => Response.json({ ...show(42), number_of_episodes: 2 }));
	expect((await getStreamingMediaPage(42, 'tv_show', null)).item.numberOfEpisodes).toBe(2);
});

it('honors a known TV exclusion even when cache persistence outlasts the refresh', async () => {
	const { cache } = installTestCache();
	fetcher.mockImplementationOnce(() => Response.json(show(31)));
	await getStreamingMediaPage(31, 'tv_show', null);
	await vi.advanceTimersByTimeAsync(10_800_000);
	cache.put.mockImplementation(() => new Promise(() => {}));
	fetcher.mockImplementationOnce(async () => {
		await new Promise((resolve) => setTimeout(resolve, 500));
		return Response.json({ ...show(31), adult: true });
	});
	const result = expect(getStreamingMediaPage(31, 'tv_show', null)).rejects.toMatchObject({
		http_status_code: 404
	});
	await vi.advanceTimersByTimeAsync(901);
	await result;
	await expect(getDetails(31, 'tv_show')).rejects.toMatchObject({ http_status_code: 404 });
});

it.each(['timeout', 'success'])(
	'does not serve a concurrent TV exclusion after %s',
	async (outcome) => {
		const id = outcome === 'timeout' ? 61 : 62;
		fetcher.mockImplementationOnce(() => Response.json(show(id)));
		await getStreamingMediaPage(id, 'tv_show', null);
		await vi.advanceTimersByTimeAsync(10_800_000);
		fetcher
			.mockImplementationOnce(async () => {
				if (outcome === 'timeout') return stall();
				await new Promise((resolve) => setTimeout(resolve, 600));
				return Response.json(show(id));
			})
			.mockImplementationOnce(() => Response.json({ ...show(id), adult: true }));
		const first = getStreamingMediaPage(id, 'tv_show', null).catch((cause) => cause);
		await vi.advanceTimersByTimeAsync(5);
		scope.locals = {};
		await expect(getStreamingMediaPage(id, 'tv_show', null)).rejects.toMatchObject({
			http_status_code: 404
		});
		await vi.advanceTimersByTimeAsync(900);
		expect(await first).toMatchObject({ http_status_code: 404 });
	}
);

it('takes a schedule 404 at headers even if the body never completes', async () => {
	fetcher.mockImplementationOnce(() => Response.json(show(63)));
	await getStreamingMediaPage(63, 'tv_show', null);
	await vi.advanceTimersByTimeAsync(10_800_000);
	const cancel = vi.fn();
	fetcher.mockImplementationOnce(
		() => new Response(new ReadableStream({ cancel }), { status: 404 })
	);
	const pending = getStreamingMediaPage(63, 'tv_show', null).catch((cause) => cause);
	await vi.advanceTimersByTimeAsync(901);
	expect(await pending).toMatchObject({ http_status_code: 404 });
	expect(cancel).toHaveBeenCalledOnce();
});

it.each(['movie', 'tv_show'] as const)(
	'rejects malformed %s dates before caching and accepts unknown dates',
	async (kind) => {
		const id = 64;
		const data = kind === 'movie' ? media(id) : show(id);
		const key = kind === 'movie' ? 'release_date' : 'first_air_date';
		fetcher
			.mockImplementationOnce(() => Response.json({ ...data, [key]: 2001 }))
			.mockImplementationOnce(() => Response.json({ ...data, [key]: null }));
		await expect(getDetails(id, kind)).rejects.toMatchObject({ http_status_code: 502 });
		expect((await getDetails(id, kind)).releaseDate).toBeNull();
		expect(fetcher).toHaveBeenCalledTimes(2);
	}
);

it('bounds cache lookup and stalled body together', async () => {
	const { cache } = installTestCache();
	cache.match.mockImplementation(() => new Promise(() => {}));
	fetcher.mockImplementationOnce(stall);
	const failed = expect(getDetails(32, 'movie')).rejects.toThrow('timed out');
	await vi.advanceTimersByTimeAsync(2500);
	expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
	await failed;
});

it.each(['movie', 'tv', 'cast'])(
	'rejects malformed %s rows before caching and recovers immediately',
	async (kind) => {
		const input = event(kind, 33);
		const invalid =
			kind === 'cast'
				? { id: 33, combined_credits: { cast: [null], crew: [] } }
				: kind === 'movie'
					? { ...media(33), credits: { cast: [null], crew: [] } }
					: { ...show(33), seasons: {} };
		const valid =
			kind === 'cast'
				? { id: 33, name: 'Person', combined_credits: { cast: [], crew: [] } }
				: kind === 'movie'
					? media(33)
					: show(33);
		fetcher
			.mockImplementationOnce(() => Response.json(invalid))
			.mockImplementationOnce(() => Response.json(valid));
		await expect((kind === 'cast' ? cast : title)(input as never)).rejects.toMatchObject({
			status: 502
		});
		if (kind === 'cast') await getPersonPage(33);
		else await getDetails(33, kind === 'movie' ? 'movie' : 'tv_show');
		expect(fetcher).toHaveBeenCalledTimes(2);
	}
);

it('normalizes malformed optional dates on series, schedule, season, episodes and search', async () => {
	const series = {
		...show(65),
		seasons: [{ season_number: 1, air_date: 2001 }],
		next_episode_to_air: { air_date: 2002 }
	};
	fetcher.mockImplementation((input) => {
		if (String(input).includes('/season/1'))
			return Response.json({
				id: 8,
				season_number: 1,
				air_date: 2003,
				episodes: [{ air_date: 2004 }],
				videos: { results: [] }
			});
		if (String(input).includes('/search/multi'))
			return Response.json({
				results: [{ ...media(65), poster_path: '/poster', media_type: 'movie', release_date: 2005 }]
			});
		return Response.json(series);
	});
	for (const time of [0, 10_800_000]) {
		await vi.advanceTimersByTimeAsync(time);
		const page = await getStreamingMediaPage(65, 'tv_show', null);
		expect(page.seasons[0].airDate).toBeNull();
		expect(page.nextEpisode?.airDate).toBeNull();
	}
	const page = await getTvSeasonPage(65, 1);
	expect(page.season.airDate).toBeNull();
	expect(page.episodes[0].airDate).toBeNull();
	const input = event('search', 65);
	input.url.searchParams.set('q', 'unknown-date');
	expect(await (await search(input as never)).json()).toMatchObject([{ year: null }]);
});

it('loads season zero with videos without an extra series GET', async () => {
	fetcher.mockImplementation((input) =>
		String(input).includes('/season/0')
			? Response.json({
					id: 8,
					season_number: 0,
					name: 'Specials',
					episodes: [],
					videos: { results: [] }
				})
			: Response.json(show(13))
	);
	expect((await getTvSeasonPage(13, 0)).season.name).toBe('Specials');
	expect(fetcher).toHaveBeenCalledTimes(2);
});

it.each(['movie', 'tv', 'cast'])(
	'returns retryable no-store on a stalled %s body without retry',
	async (kind) => {
		fetcher.mockImplementation(stall);
		const input = event(kind, 20);
		const result = (kind === 'cast' ? cast : title)(input as never);
		const failed = expect(result).rejects.toMatchObject({ status: 504 });
		await vi.advanceTimersByTimeAsync(2500);
		await failed;
		expect(input.setHeaders).toHaveBeenCalledWith(
			expect.objectContaining({ 'Cache-Control': 'no-store' })
		);
		expect(fetcher).toHaveBeenCalledTimes(1);
	}
);

it('does not cache a throttled search and forwards abort', async () => {
	fetcher
		.mockImplementationOnce(() => new Response('', { status: 429 }))
		.mockImplementationOnce(stall);
	const input = event('search', 20);
	const response = search(input as never);
	await vi.advanceTimersByTimeAsync(2500);
	expect((await response).status).toBe(503);
	expect(input.setHeaders).toHaveBeenCalledWith(
		expect.objectContaining({ 'Cache-Control': 'no-store' })
	);
	const controller = new AbortController();
	input.request = new Request(input.url, { signal: controller.signal });
	const pending = search(input as never);
	await vi.advanceTimersByTimeAsync(1);
	controller.abort();
	await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
	expect(fetcher.mock.calls[1][1].signal.aborted).toBe(true);
});

it('filters, ranks and deduplicates cast credits on fill, not on every page render', async () => {
	const credit = (id: number, vote_count: number) => ({
		id,
		media_type: 'movie',
		title: `Film ${vote_count}`,
		poster_path: '/poster',
		vote_count,
		order: 0
	});
	fetcher.mockImplementation(() =>
		Response.json({
			id: 22,
			name: 'Person',
			combined_credits: {
				cast: [
					credit(1, 1),
					credit(2, 20),
					credit(1, 30),
					{ ...credit(3, 10), adult: true },
					{ ...credit(4, 10), poster_path: null }
				],
				crew: []
			}
		})
	);
	const page = await getPersonPage(22);
	// Ranking inputs stay out of the page data.
	expect(page.combinedCredits).toEqual([
		{
			tmdbId: 1,
			creativeWorkType: 'movie',
			title: 'Film 30',
			poster: { source: 'tmdb', path: '/poster' }
		},
		{
			tmdbId: 2,
			creativeWorkType: 'movie',
			title: 'Film 20',
			poster: { source: 'tmdb', path: '/poster' }
		}
	]);
	expect((await getPersonPage(22)).combinedCredits).toBe(page.combinedCredits);
	expect(fetcher).toHaveBeenCalledTimes(1);
});

it.each([
	[80, 'external_ids', 'unexpected'],
	[81, 'external_ids', true],
	[82, 'last_episode_to_air', 'unexpected'],
	[83, 'next_episode_to_air', true],
	[84, 'next_episode_to_air', 7]
])(
	'renders title %i whose %s is a truthy non-object (%s), as before trimming',
	async (id, key, value) => {
		const kind = key === 'external_ids' ? 'movie' : 'tv_show';
		fetcher.mockImplementation(() =>
			Response.json({ ...(kind === 'movie' ? media(id) : show(id)), [key]: value })
		);
		const page = await getStreamingMediaPage(id, kind, 'DE');
		expect(page.imdb_id).toBeNull();
		expect(page.streaming?.link).toBe('de');
		if (key === 'last_episode_to_air') expect(page.lastEpisode).toMatchObject({ airDate: null });
		if (key === 'next_episode_to_air') expect(page.nextEpisode).toMatchObject({ still: null });
		expect(fetcher).toHaveBeenCalledTimes(1);
		scope.locals = {};
		await getStreamingMediaPage(id, kind, 'DE');
		expect(fetcher).toHaveBeenCalledTimes(1);
	}
);

it('keeps both date keys of a response that carries them, so every reader decides as before', async () => {
	// Readers of the cached title test `release_date`; the page source tests `first_air_date`.
	fetcher.mockImplementation(() =>
		Response.json({
			...show(71),
			release_date: '2019-02-03',
			runtime: 95,
			seasons: [{ id: 1, name: 'Season 1', season_number: 1, episode_count: 3 }],
			networks: [{ id: 2, name: 'Network' }]
		})
	);
	const page = await getStreamingMediaPage(71, 'tv_show', null);
	expect(page.item).toMatchObject({
		releaseDate: '2019-02-03',
		runtime: 95,
		numberOfSeasons: null
	});
	expect(page.seasons).toHaveLength(1);
	expect(page.network).toBe('Network');
	fetcher.mockImplementation(() =>
		Response.json({ ...media(72), first_air_date: '2018-01-01', name: 'Other' })
	);
	const movie = await getStreamingMediaPage(72, 'movie', null);
	expect(movie.item).toMatchObject({ title: 'Movie', releaseDate: '2020-01-01' });
	expect(movie.seasons).toEqual([]);
});
