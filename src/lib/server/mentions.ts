import {
	isCanonicalResourceUri,
	isCid,
	isDatetime,
	isDid,
	parseCanonicalResourceUri
} from '@atcute/lexicons/syntax';
import { recordsTableName, visibleRecordSql, type ContrailConfig } from '@atmo-dev/contrail';
import { env } from '$env/dynamic/private';

export const collection = 'watch.atmo.movie.mention';
export function publisher(settings: Record<string, string | undefined> = env) {
	const did = settings.BLUESKY_REVIEW_PUBLISHER;
	return settings.BLUESKY_REVIEWS === 'true' && isDid(did) ? did : null;
}
export type Mention = {
	subject: { uri: string; cid: string };
	author: string;
	subjectCreatedAt: string;
	createdAt: string;
	tmdbId: number;
	sentiment?: number;
	containsSpoilers?: boolean;
};
export function validMention(value: Record<string, unknown>): boolean {
	const { subject, author, subjectCreatedAt, createdAt, tmdbId, sentiment } =
		value as Partial<Mention>;
	if (
		value.$type !== collection ||
		!isDid(author) ||
		!isCanonicalResourceUri(subject?.uri) ||
		!isCid(subject?.cid)
	)
		return false;
	const uri = parseCanonicalResourceUri(subject.uri);
	return (
		uri.repo === author &&
		uri.collection === 'app.bsky.feed.post' &&
		isDatetime(subjectCreatedAt) &&
		isDatetime(createdAt) &&
		Number.isFinite(Date.parse(subjectCreatedAt)) &&
		Number.isFinite(Date.parse(createdAt)) &&
		typeof tmdbId === 'number' &&
		Number.isSafeInteger(tmdbId) &&
		tmdbId > 0 &&
		(value.containsSpoilers === undefined || typeof value.containsSpoilers === 'boolean') &&
		(sentiment === undefined || (Number.isInteger(sentiment) && Math.abs(sentiment) <= 100))
	);
}
export function withMentions(config: ContrailConfig, did: string | null): ContrailConfig {
	if (!did) return config;
	return {
		...config,
		collections: {
			...config.collections,
			mention: {
				collection,
				repos: [did],
				methods: [],
				recordFilter: (value) => value.author !== did && validMention(value),
				timeField: 'subjectCreatedAt'
			}
		}
	};
}
const table = recordsTableName('mention');
const time = "julianday(json_extract(record,'$.subjectCreatedAt'))";
const movie = "json_extract(record,'$.tmdbId')";
const author = "json_extract(record,'$.author')";
const post = "json_extract(record,'$.subject.uri')";
export const mentionIndexes = [movie, author, `${author},${movie}`, post, ''].map(
	(expr, i) =>
		`CREATE INDEX IF NOT EXISTS idx_sky_${i} ON ${table}(did,${expr ? `${expr},` : ''}${time} DESC,uri DESC)`
);
export const moviePresenceSql = `SELECT 1 FROM ${table} m WHERE m.did=?1 AND ${movie}=?2 AND m.cid IS NOT NULL AND ${visibleRecordSql('m')} LIMIT 1`;
export const recentMentionsSql = `SELECT m.uri,m.cid,m.record FROM ${table} m
	WHERE m.did=?1 AND ${time} BETWEEN julianday(?2, '-7 days') AND julianday(?2)
	AND m.cid IS NOT NULL AND ${visibleRecordSql('m')}
	ORDER BY ${time} DESC,m.uri DESC LIMIT 300`;

export type MentionRef = { uri: string; cid: string };
export async function recentMentions(db: D1Database, did: string, now: number) {
	const { results } = await db
		.prepare(recentMentionsSql)
		.bind(did, new Date(now).toISOString())
		.all<MentionRef & { record: string }>();
	const seen = new Set<string>();
	return results.flatMap(({ uri, cid, record }) => {
		const row = JSON.parse(record);
		if (!validMention(row) || row.author === did || seen.has(row.subject.uri)) return [];
		seen.add(row.subject.uri);
		return [{ ref: { uri, cid }, row: row as Mention }];
	});
}

// A ranking is only a list of association references. Recheck the publisher,
// exact revision, visibility, and original post date for each requested slice.
export async function rankedMentions(db: D1Database, did: string, cursor?: string) {
	if (cursor && !/^rank:(20|40|60|80)$/.test(cursor)) return;
	const offset = cursor ? Number(cursor.slice(5)) : 0;
	const cache = await db
		.prepare('SELECT refs FROM watch_sky_popular WHERE id=1 AND publisher=? AND updated>0')
		.bind(did)
		.first<{ refs: string }>()
		.catch(() => null);
	if (!cache) return;
	const refs: MentionRef[] = JSON.parse(cache.refs);
	if (!refs.length) return;
	const { results } = await db
		.prepare(
			`SELECT m.record FROM json_each(?1) r CROSS JOIN ${table} m
		WHERE m.uri=json_extract(r.value,'$.uri') AND m.cid=json_extract(r.value,'$.cid') AND m.did=?2
		AND ${time} BETWEEN julianday(?3, '-7 days') AND julianday(?3) AND ${visibleRecordSql('m')} ORDER BY r.key`
		)
		.bind(JSON.stringify(refs.slice(offset, offset + 20)), did, new Date(Date.now()).toISOString())
		.all<{ record: string }>();
	const rows = results
		.map((r) => JSON.parse(r.record))
		.filter((r) => validMention(r) && r.author !== did) as Mention[];
	return { rows, cursor: offset + 20 < refs.length ? `rank:${offset + 20}` : null };
}
export type Selection = {
	movieId?: number;
	actors?: string[];
	exclude?: string[];
	uri?: string;
	cursor?: string;
};
// Seek each actor's own range, not a scan of all publishers or all movie history.
export function mentionQuery(
	did: string,
	{ movieId, actors, exclude, uri, cursor }: Selection,
	limit: number
) {
	const filters = ['did=?1'];
	const args: (string | number)[] = [did];
	if (movieId) filters.push(`${movie}=?${args.push(movieId)}`);
	if (exclude?.length)
		filters.push(
			`${author} NOT IN (SELECT value FROM json_each(?${args.push(JSON.stringify(exclude))}))`
		);
	if (uri) filters.push(`${post}=?${args.push(uri)}`);
	if (cursor) {
		const [date, key] = JSON.parse(cursor);
		if (!isDatetime(date) || !isCanonicalResourceUri(key)) throw new Error('Bad cursor');
		filters.push(`(${time},uri)<(julianday(?${args.push(date)}),?${args.push(key)})`);
	}
	const where = filters.join(' AND ');
	const order = `ORDER BY ${time} DESC,uri DESC LIMIT ${limit + 1}`;
	const source = actors
		? `json_each(?${args.push(JSON.stringify(actors))}) a CROSS JOIN ${table} m ON m.uri IN (SELECT uri FROM ${table} s WHERE ${where} AND ${author}=a.value AND s.cid IS NOT NULL AND ${visibleRecordSql('s')} ${order})`
		: `${table} m`;
	return {
		sql: `SELECT m.record,m.uri FROM ${source} ${actors ? '' : `WHERE ${where} AND m.cid IS NOT NULL AND ${visibleRecordSql('m')}`} ${order}`,
		args
	};
}
export async function selectMentions(
	db: D1Database,
	did: string,
	selection: Selection,
	limit: number
) {
	const { sql, args } = mentionQuery(did, selection, limit);
	const { results } = await db
		.prepare(sql)
		.bind(...args)
		.all<{ record: string; uri: string }>();
	// Advance across the raw window even if read-side validation drops every row.
	const window = results
		.slice(0, limit)
		.map((row) => ({ uri: row.uri, value: JSON.parse(row.record) }));
	const rows = window
		.map((row) => row.value)
		.filter((record) => record.author !== did && validMention(record)) as Mention[];
	const last = window.at(-1);
	return {
		rows,
		cursor:
			results.length > limit && last
				? JSON.stringify([last.value.subjectCreatedAt, last.uri])
				: null
	};
}
