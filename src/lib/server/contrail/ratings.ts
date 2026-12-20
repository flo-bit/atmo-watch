import { getDialect, recordsTableName, visibleRecordSql, type Database } from '@atmo-dev/contrail';

/**
 * A person may log the same title several times (rewatches). Their current
 * rating is the rated review (1–10) with the latest `createdAt`; rating 0 means
 * "no rating" and never counts. These helpers build SQL that keeps one row per
 * person and title, so aggregates count each person once.
 */

const MEDIA_TYPES = `('movie', 'tv_show')`;

function reviewExpressions(db: Database, alias = 'r') {
	const dialect = getDialect(db);
	const column = `${alias}.record`;
	return {
		workType: dialect.jsonExtract(column, 'creativeWorkType'),
		tmdbId: dialect.jsonExtract(column, 'identifiers.tmdbId'),
		rating: dialect.jsonExtract(column, 'rating'),
		createdAt: dialect.jsonExtract(column, 'createdAt')
	};
}

/** Ratings that count: integers 1–10. */
export function ratedCondition(rating: string) {
	return `TYPEOF(${rating}) IN ('integer', 'real') AND CAST(${rating} AS REAL) BETWEEN 1 AND 10`;
}

/**
 * Newest log first: by watched time, then by index time, then by record key
 * (TIDs grow). The profile and diary use the same order for "latest rating".
 */
export function latestFirst(createdAt: string, alias = 'r') {
	return `COALESCE(julianday(${createdAt}), 0) DESC, ${alias}.time_us DESC, ${alias}.uri DESC`;
}

type RatingSummaryRow = { bucket: number; rating_count: number; rating_sum: number };

export async function ratingSummaryResponse(db: Database, params: URLSearchParams) {
	const creativeWorkType = params.get('creativeWorkType');
	const tmdbId = Number(params.get('tmdbId'));
	if (
		(creativeWorkType !== 'movie' && creativeWorkType !== 'tv_show') ||
		!Number.isSafeInteger(tmdbId) ||
		tmdbId < 1
	) {
		return Response.json(
			{ error: 'InvalidRequest', message: 'Invalid media identity' },
			{ status: 400 }
		);
	}

	const { workType, tmdbId: recordTmdbId, rating, createdAt } = reviewExpressions(db);
	const result = await db
		.prepare(
			`WITH latest AS (
			   SELECT CAST(${rating} AS REAL) AS rating,
			          ROW_NUMBER() OVER (PARTITION BY r.did ORDER BY ${latestFirst(createdAt)}) AS rank
			     FROM ${recordsTableName('review')} r
			    WHERE r.cid IS NOT NULL
			      AND r.record IS NOT NULL AND ${visibleRecordSql('r')}
			      AND ${recordTmdbId} = ?
			      AND ${workType} = ?
			      AND ${ratedCondition(rating)}
			 )
			 SELECT CAST(ROUND(rating) AS INTEGER) AS bucket,
			        COUNT(*) AS rating_count,
			        SUM(rating) AS rating_sum
			   FROM latest
			  WHERE rank = 1
			  GROUP BY 1`
		)
		.bind(String(tmdbId), creativeWorkType)
		.all<RatingSummaryRow>();

	return Response.json(summarizeRatings(result.results));
}

/**
 * Count, average and half-star histogram (index 0 = rating 1, index 9 = rating
 * 10) from per-bucket counts. Ratings are integers in practice; a fractional
 * one goes into its nearest bucket but keeps its exact value in the average.
 */
export function summarizeRatings(rows: RatingSummaryRow[]) {
	const histogram = Array.from({ length: 10 }, () => 0);
	let count = 0;
	let total = 0;
	for (const row of rows) {
		if (row.bucket < 1 || row.bucket > 10) continue;
		histogram[row.bucket - 1] += row.rating_count;
		count += row.rating_count;
		total += row.rating_sum;
	}
	return {
		count,
		...(count > 0 ? { score: String(total / count), histogram } : {})
	};
}

type TopRatedRow = {
	creative_work_type: 'movie' | 'tv_show';
	tmdb_id: number;
	rating_count: number;
	score: number;
	weighted_score: number;
};

export const TOP_RATED_LIMIT = 20;
export const TOP_RATED_WINDOW_DAYS = 30;
export const TOP_RATED_PRIOR_COUNT = 3;
export const TOP_RATED_PRIOR_SCORE = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

export async function topRatedResponse(db: Database, now = Date.now()) {
	const { workType, tmdbId, rating, createdAt } = reviewExpressions(db);
	// time_us is derived from createdAt (clamped to ingestion time), so backdated
	// logs and imports fall outside the window. A person's latest rating of a
	// title is in the window whenever any of their ratings of it is.
	const cutoffUs = (now - TOP_RATED_WINDOW_DAYS * DAY_MS) * 1000;
	const priorTotal = TOP_RATED_PRIOR_COUNT * TOP_RATED_PRIOR_SCORE;
	const result = await db
		.prepare(
			`WITH recent AS (
			   SELECT ${workType} AS creative_work_type,
			          CAST(${tmdbId} AS INTEGER) AS tmdb_id,
			          CAST(${rating} AS REAL) AS rating,
			          r.time_us,
			          ROW_NUMBER() OVER (
			            PARTITION BY r.did, ${workType}, CAST(${tmdbId} AS INTEGER)
			            ORDER BY ${latestFirst(createdAt)}
			          ) AS rank
			     FROM ${recordsTableName('review')} r
			    WHERE r.cid IS NOT NULL
			      AND r.record IS NOT NULL AND ${visibleRecordSql('r')}
			      AND r.time_us >= ?
			      AND ${workType} IN ${MEDIA_TYPES}
			      AND TYPEOF(${tmdbId}) IN ('text', 'integer')
			      AND CAST(${tmdbId} AS TEXT) <> ''
			      AND CAST(${tmdbId} AS TEXT) NOT GLOB '*[^0-9]*'
			      AND CAST(${tmdbId} AS INTEGER) BETWEEN 1 AND 2147483647
			      AND ${ratedCondition(rating)}
			 ), ranked AS (
			   SELECT creative_work_type,
			          tmdb_id,
			          COUNT(*) AS rating_count,
			          AVG(rating) AS score,
			          (SUM(rating) + ?) / (COUNT(*) + ?) AS weighted_score,
			          MAX(time_us) AS latest_time_us
			     FROM recent
			    WHERE rank = 1
			    GROUP BY creative_work_type, tmdb_id
			 )
			 SELECT creative_work_type, tmdb_id, rating_count, score, weighted_score
			   FROM ranked
			  ORDER BY weighted_score DESC,
			           rating_count DESC,
			           score DESC,
			           latest_time_us DESC,
			           creative_work_type ASC,
			           tmdb_id ASC
			  LIMIT ?`
		)
		.bind(cutoffUs, priorTotal, TOP_RATED_PRIOR_COUNT, TOP_RATED_LIMIT)
		.all<TopRatedRow>();

	return Response.json(
		{
			items: result.results.map((row) => ({
				creativeWorkType: row.creative_work_type,
				tmdbId: row.tmdb_id,
				score: String(row.score),
				weightedScore: String(row.weighted_score),
				count: row.rating_count
			})),
			windowDays: TOP_RATED_WINDOW_DAYS,
			priorCount: TOP_RATED_PRIOR_COUNT,
			priorScore: String(TOP_RATED_PRIOR_SCORE)
		},
		{ headers: { 'Cache-Control': 'public, max-age=21600' } }
	);
}
