import type { Did } from '@atcute/lexicons';
import { getAtprotoCdnImageUrl } from '$lib/atproto/images';
import { contrail } from '$lib/contrail-client.server';
import type * as ListDiary from '$lib/contrail/types/types/watch/atmo/review/listDiary';
import { createdAtToWatchedDate } from '$lib/diary';
import { fillMissingPosters } from '$lib/tmdb-posters.server';
import { yearOf } from '$lib/utils';
import type { DiaryEntry, DiaryPage, MediaImage } from '$lib/types';

export const DIARY_PAGE_SIZE = 50;

type Source = {
	creativeWorkType?: string;
	identifiers?: { tmdbId?: string };
	title?: string;
	poster?: unknown;
	posterUrl?: string;
	releaseDate?: string;
};

function getPoster(did: string, value: Source): MediaImage | null {
	if (value.poster) {
		const url = getAtprotoCdnImageUrl({ did, blob: value.poster, preset: 'feed_thumbnail' });
		if (url) return { source: 'remote', url };
	}
	return value.posterUrl ? { source: 'remote', url: value.posterUrl } : null;
}

function toDiaryEntry(entry: ListDiary.Entry): DiaryEntry | undefined {
	const value: Source | undefined = entry.kind === 'review' ? entry.review : entry.listItem;
	const watchedDate = createdAtToWatchedDate(entry.watchedAt);
	if (!value || !watchedDate || !value.title) return undefined;

	const creativeWorkType = value.creativeWorkType;
	if (creativeWorkType !== 'movie' && creativeWorkType !== 'tv_show') return undefined;
	const tmdbId = Number(value.identifiers?.tmdbId);
	if (!Number.isSafeInteger(tmdbId) || tmdbId < 1) return undefined;

	const review = entry.kind === 'review' ? entry.review : undefined;
	const rating = review?.rating ?? 0;
	return {
		uri: entry.uri,
		kind: entry.kind === 'review' ? 'review' : 'watched',
		watchedDate,
		media: {
			creativeWorkType,
			tmdbId,
			title: value.title,
			poster: getPoster(entry.did, value),
			year: yearOf(value.releaseDate)
		},
		rating: Number.isInteger(rating) && rating >= 1 && rating <= 10 ? rating : 0,
		isRevisit: review ? review.isRevisit === true : entry.rewatch === true,
		hasText: Boolean(review?.text?.trim())
	};
}

/** One page of a person's diary, newest first. Personal and uncached. */
export async function getDiaryPage(did: Did, cursor?: string): Promise<DiaryPage> {
	// Contrail fetches a person's records on their first actor query. The diary
	// is a custom query, so run those first; they are cheap once done.
	if (!cursor) {
		await Promise.all(
			(
				[
					'watch.atmo.review.listRecords',
					'watch.atmo.list.listRecords',
					'watch.atmo.listItem.listRecords'
				] as const
			).map((method) =>
				contrail.get(method, { params: { actor: did, limit: 1 } }).catch(() => undefined)
			)
		);
	}

	const response = await contrail.get('watch.atmo.review.listDiary', {
		params: { actor: did, limit: DIARY_PAGE_SIZE, ...(cursor ? { cursor } : {}) }
	});
	if (!response.ok) throw new Error(`Could not load diary from Contrail (${response.status})`);

	const entries = response.data.entries.flatMap((entry) => toDiaryEntry(entry) ?? []);
	await fillMissingPosters(entries.map((entry) => entry.media));
	return { entries, cursor: response.data.cursor ?? null };
}
