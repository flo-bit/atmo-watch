import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/contrail-client.server', () => ({ contrail: {} }));

import { listItemToMedia } from './lists.server';
import { reviewFromRecord } from '@atmo-dev/kit/watch-data';

const did = 'did:plc:c764uyv2vgzswy5gpc4jgknf' as const;

// popfeed.social's own watched-list items carry only the TMDB id: no title, no poster.
describe('records with only a TMDB id', () => {
	it('keeps list items for the poster lookup to fill', () => {
		const media = listItemToMedia({
			uri: `at://${did}/social.popfeed.feed.listItem/3m6ruajm6j42z`,
			did,
			value: {
				$type: 'social.popfeed.feed.listItem',
				addedAt: '2025-10-10T12:47:32.008Z',
				listUri: `at://${did}/social.popfeed.feed.list/3mxiybmmdmk2c`,
				listType: 'watched_movies',
				identifiers: { tmdbId: '1265063' },
				creativeWorkType: 'movie'
			}
		});
		expect(media).toEqual({
			creativeWorkType: 'movie',
			tmdbId: 1265063,
			title: '',
			poster: null,
			year: null
		});
	});

	it('keeps reviews', () => {
		const record = {
			uri: `at://${did}/social.popfeed.feed.review/3abc`,
			did,
			value: {
				$type: 'social.popfeed.feed.review',
				createdAt: '2026-11-01T12:00:00.000Z',
				creativeWorkType: 'movie',
				identifiers: { tmdbId: '603' },
				rating: 8,
				text: 'Great.'
			}
		};
		const review = reviewFromRecord(record);
		expect(review?.media).toMatchObject({ tmdbId: 603, title: '', poster: null });
	});
});
