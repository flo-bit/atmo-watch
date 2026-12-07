import { describe, expect, it } from 'vitest';
import {
	createdAtToWatchedDate,
	groupByMonth,
	isAllowedWatchedDate,
	latestRatedPerMedia,
	watchedDateToCreatedAt
} from '$lib/diary';
import {
	buildReviewRecord,
	buildWatchedListItem,
	isWatchedMarker,
	logKind,
	watchedItemDates
} from './log-records';

const media = {
	creativeWorkType: 'movie' as const,
	tmdbId: 603,
	posterUrl: 'https://image.tmdb.org/t/p/w500/poster.jpg'
};
const metadata = {
	title: 'The Matrix',
	backdrop: null,
	genres: ['Action'],
	imdbId: 'tt0133093',
	releaseDate: '1999-03-31',
	mainCredit: 'Lana Wachowski',
	mainCreditRole: 'director'
};
const NOW = Date.parse('2026-12-07T15:30:00.000Z');

describe('watched dates', () => {
	it('stores past days at 12:00 UTC and today with the real time', () => {
		expect(watchedDateToCreatedAt('2026-11-02', NOW)).toBe('2026-11-02T12:00:00.000Z');
		expect(watchedDateToCreatedAt('2026-12-07', NOW)).toBe('2026-12-07T15:30:00.000Z');
		expect(createdAtToWatchedDate('2026-11-02T12:00:00.000Z')).toBe('2026-11-02');
	});

	it('rejects future and malformed dates', () => {
		expect(isAllowedWatchedDate('2026-12-07', NOW)).toBe(true);
		// Already "today" east of UTC.
		expect(isAllowedWatchedDate('2026-12-08', NOW)).toBe(true);
		expect(isAllowedWatchedDate('2026-12-09', NOW)).toBe(false);
		expect(isAllowedWatchedDate('2026-02-30', NOW)).toBe(false);
		expect(isAllowedWatchedDate('yesterday', NOW)).toBe(false);
	});
});

describe('log records', () => {
	const log = {
		createdAt: '2026-11-02T12:00:00.000Z',
		rating: 7,
		text: 'Better the second time.',
		containsSpoilers: false,
		isRevisit: true
	};

	it('builds a popfeed review for a logged watch', () => {
		const record = buildReviewRecord({ media, metadata, poster: { ref: 'blob' }, log });
		expect(record).toMatchObject({
			$type: 'social.popfeed.feed.review',
			identifiers: { tmdbId: '603', imdbId: 'tt0133093' },
			creativeWorkType: 'movie',
			title: 'The Matrix',
			rating: 7,
			createdAt: '2026-11-02T12:00:00.000Z',
			isRevisit: true,
			text: 'Better the second time.',
			containsSpoilers: false,
			posterUrl: media.posterUrl,
			poster: { ref: 'blob' },
			releaseDate: '1999-03-31',
			mainCredit: 'Lana Wachowski',
			facets: [],
			tags: []
		});
	});

	it('keeps unknown fields when editing', () => {
		const record = buildReviewRecord({
			existing: {
				$type: 'social.popfeed.feed.review',
				identifiers: { tmdbId: '603', tmdbTvSeriesId: 'x' },
				tags: ['fav'],
				someOtherClientField: 1
			},
			media,
			metadata,
			log: { ...log, isRevisit: false }
		});
		expect(record).toMatchObject({
			identifiers: { tmdbId: '603', tmdbTvSeriesId: 'x' },
			tags: ['fav'],
			someOtherClientField: 1,
			isRevisit: false
		});
	});

	it('writes unrated watches as watched-list items, never rating-0 reviews', () => {
		expect(logKind({ rating: 0, text: '  ' })).toBe('watched');
		expect(logKind({ rating: 0, text: 'No stars, just words' })).toBe('review');
		expect(logKind({ rating: 1, text: '' })).toBe('review');

		const item = buildWatchedListItem({
			listUri: 'at://did:plc:a/social.popfeed.feed.list/l',
			listType: 'watched',
			media,
			metadata,
			...watchedItemDates('2026-11-02T12:00:00.000Z', 'log', NOW)
		});
		expect(item).toMatchObject({
			$type: 'social.popfeed.feed.listItem',
			listType: 'watched',
			identifiers: { tmdbId: '603' },
			completedAt: '2026-11-02T12:00:00.000Z',
			addedAt: '2026-12-07T15:30:00.000Z',
			status: '#finished'
		});
	});

	it('keeps diary logs and watched markers apart', () => {
		const today = watchedDateToCreatedAt('2026-12-07', NOW);
		const logDates = watchedItemDates(today, 'log', NOW);
		expect(logDates.addedAt).not.toBe(logDates.completedAt);
		expect(watchedItemDates(today, 'marker', NOW)).toEqual({ addedAt: today, completedAt: today });
		expect(isWatchedMarker(logDates)).toBe(false);
		expect(isWatchedMarker(watchedItemDates(today, 'marker', NOW))).toBe(true);
		expect(isWatchedMarker({ addedAt: today })).toBe(true);
	});
});

describe('latest rating per title', () => {
	const entry = (uri: string, tmdbId: number, rating: number, createdAt: string) => ({
		uri,
		rating,
		createdAt,
		media: { creativeWorkType: 'movie', tmdbId }
	});

	it('keeps the newest rated log and skips unrated ones', () => {
		const result = latestRatedPerMedia([
			entry('a', 1, 4, '2026-01-01T12:00:00.000Z'),
			entry('b', 1, 9, '2026-02-01T12:00:00.000Z'),
			entry('c', 1, 0, '2026-03-01T12:00:00.000Z'),
			entry('d', 2, 0, '2026-03-01T12:00:00.000Z')
		]);
		expect(result.map((item) => item.uri)).toEqual(['b']);
	});
});

describe('diary months', () => {
	it('groups newest-first entries by month', () => {
		const months = groupByMonth([
			{ watchedDate: '2026-12-03' },
			{ watchedDate: '2026-12-01' },
			{ watchedDate: '2026-10-31' }
		]);
		expect(months.map((month) => [month.label, month.entries.length])).toEqual([
			['December 2026', 2],
			['October 2026', 1]
		]);
	});
});
