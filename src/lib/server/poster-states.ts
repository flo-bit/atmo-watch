import { getDialect, recordsTableName, visibleRecordSql, type Database } from '@atmo-dev/contrail';
import { isLikedList } from '$lib/liked';
import {
	isWatchedList,
	type MediaIdentity,
	mediaKey,
	type SupportedCreativeWorkType
} from '@atmo-dev/kit/watch-data';
import type { PosterState } from '$lib/types';
import {
	toMediaListState,
	watchlistsFor,
	type StateItem,
	type StateList,
	type StateReview
} from './media-state';

/** Most titles one lookup answers; a page of posters fits. */
export const MAX_POSTER_STATES = 100;

type ListRow = { uri: string; name: string | null; list_type: string | null };
type ItemRow = {
	uri: string;
	cid: string;
	creative_work_type: string;
	tmdb_id: string;
	list_uri: string;
	added_at: string | null;
	completed_at: string | null;
};
type ReviewRow = {
	uri: string;
	creative_work_type: string;
	tmdb_id: string;
	created_at: string | null;
	rating: number | null;
};

const placeholders = (count: number) => Array.from({ length: count }, () => '?').join(', ');

/**
 * One person's watched/liked/watchlist state for many titles at once, from
 * the index: their lists, then only the matching list items and reviews.
 * Items and reviews are read through Watch's per-person media indexes
 * (`idx_watch_listItem_did_media`, `idx_watch_review_did_media`), so the cost
 * follows the titles asked for, not the size of the person's history.
 * The result is per viewer; never cache it publicly.
 */
export async function loadPosterStates(
	db: Database,
	did: string,
	media: MediaIdentity[]
): Promise<Record<string, PosterState>> {
	const wanted = new Map<string, MediaIdentity>();
	for (const entry of media.slice(0, MAX_POSTER_STATES)) wanted.set(mediaKey(entry), entry);
	if (wanted.size === 0) return {};

	const field = (alias: string, path: string) =>
		getDialect(db).jsonExtract(`${alias}.record`, path);
	const listRows = await db
		.prepare(
			`SELECT l.uri, ${field('l', 'name')} AS name, ${field('l', 'listType')} AS list_type
			   FROM ${recordsTableName('list')} l
			  WHERE l.did = ? AND l.record IS NOT NULL AND ${visibleRecordSql('l')}`
		)
		.bind(did)
		.all<ListRow>();
	const lists: StateList[] = listRows.results.flatMap((row) =>
		typeof row.name === 'string'
			? [
					{
						uri: row.uri,
						name: row.name.trim() || 'Untitled list',
						...(row.list_type ? { listType: row.list_type } : {})
					}
				]
			: []
	);

	const byType = new Map<SupportedCreativeWorkType, string[]>();
	for (const entry of wanted.values()) {
		byType.set(entry.creativeWorkType, [
			...(byType.get(entry.creativeWorkType) ?? []),
			String(entry.tmdbId)
		]);
	}

	const items = new Map<string, StateItem[]>();
	const reviews = new Map<string, StateReview[]>();
	const push = <T>(map: Map<string, T[]>, key: string, value: T) =>
		map.set(key, [...(map.get(key) ?? []), value]);

	await Promise.all(
		[...byType].flatMap(([creativeWorkType, tmdbIds]) => {
			// Only the lists with their own toggle matter on a poster.
			const listUris = lists
				.filter(
					(list) =>
						isWatchedList(list, creativeWorkType) ||
						isLikedList(list) ||
						watchlistsFor([list], creativeWorkType).length > 0
				)
				.map((list) => list.uri);
			const ids = placeholders(tmdbIds.length);
			const itemQuery = listUris.length
				? db
						.prepare(
							`SELECT li.uri, li.cid, ${field('li', 'creativeWorkType')} AS creative_work_type,
							        ${field('li', 'identifiers.tmdbId')} AS tmdb_id,
							        ${field('li', 'listUri')} AS list_uri,
							        ${field('li', 'addedAt')} AS added_at,
							        ${field('li', 'completedAt')} AS completed_at
							   FROM ${recordsTableName('listItem')} li
							  WHERE li.did = ? AND li.cid IS NOT NULL AND ${visibleRecordSql('li')}
							    AND ${field('li', 'listUri')} IN (${placeholders(listUris.length)})
							    AND ${field('li', 'creativeWorkType')} = ?
							    AND ${field('li', 'identifiers.tmdbId')} IN (${ids})`
						)
						.bind(did, ...listUris, creativeWorkType, ...tmdbIds)
						.all<ItemRow>()
						.then((result) => {
							for (const row of result.results) {
								push(items, `${row.creative_work_type}:${row.tmdb_id}`, {
									uri: row.uri,
									cid: row.cid,
									value: {
										listUri: row.list_uri,
										addedAt: row.added_at ?? undefined,
										completedAt: row.completed_at ?? undefined
									}
								});
							}
						})
				: Promise.resolve();
			const reviewQuery = db
				.prepare(
					`SELECT r.uri, ${field('r', 'creativeWorkType')} AS creative_work_type,
					        ${field('r', 'identifiers.tmdbId')} AS tmdb_id,
					        ${field('r', 'createdAt')} AS created_at,
					        ${field('r', 'rating')} AS rating
					   FROM ${recordsTableName('review')} r
					  WHERE r.did = ? AND r.cid IS NOT NULL AND ${visibleRecordSql('r')}
					    AND ${field('r', 'creativeWorkType')} = ?
					    AND ${field('r', 'identifiers.tmdbId')} IN (${ids})`
				)
				.bind(did, creativeWorkType, ...tmdbIds)
				.all<ReviewRow>()
				.then((result) => {
					for (const row of result.results) {
						push(reviews, `${row.creative_work_type}:${row.tmdb_id}`, {
							uri: row.uri,
							value: { createdAt: row.created_at ?? undefined, rating: row.rating ?? undefined }
						});
					}
				});
			return [itemQuery, reviewQuery];
		})
	);

	const states: Record<string, PosterState> = {};
	for (const [key, entry] of wanted) {
		const state = toMediaListState(
			lists,
			items.get(key) ?? [],
			reviews.get(key) ?? [],
			entry.creativeWorkType
		);
		states[key] = {
			watched: state.watched,
			liked: state.liked,
			watchlisted: state.watchlisted,
			watchlistTargets: state.watchlistTargets,
			diaryEntries: state.diaryEntries
		};
	}
	return states;
}
