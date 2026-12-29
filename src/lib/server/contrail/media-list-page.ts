import { getDialect, recordsTableName, visibleRecordSql, type Database } from '@atmo-dev/contrail';
import type { ResourceUri } from '@atcute/lexicons';
import type * as ListRecords from '$lib/contrail/types/types/watch/atmo/list/listRecords';
import type * as ListItems from '$lib/contrail/types/types/watch/atmo/listItem/listRecords';
import { uriOwner } from './list-owner';

type PageRow = {
	rkey: string;
	cid: string;
	metadata: string;
	total: number;
	pages: number;
	start: number;
	n: number;
	uri: ResourceUri | null;
	record: string | null;
};

/**
 * Count all visible owner items for the header, but page only displayable media.
 * Rank narrow keys first, joining the payloads only for this page and the ten
 * previews. Even an explicit 10,000-URI itemOrder stays inside the projection.
 * MAX(key) matches orderListItems' last-wins Map. Ties keep listRecords order.
 */
export async function mediaListPage(db: Database, uri: ResourceUri, page: number, size: number) {
	const owner = uriOwner(uri);
	if (!owner) return null;
	const field = (path: string) => getDialect(db).jsonExtract('li.record', path);
	const items = recordsTableName('listItem');
	const id = field('identifiers.tmdbId');
	const { results } = await db
		.prepare(
			`WITH target AS MATERIALIZED (
		   SELECT l.rkey, l.cid, json_remove(l.record, '$.itemOrder') AS metadata,
		          json_extract(l.record, '$.itemOrder') AS ordering
		     FROM ${recordsTableName('list')} l
		    WHERE l.uri = ? AND l.did = ? AND ${visibleRecordSql('l')}
		 ), explicit AS (
		   SELECT value AS uri, MAX(key) AS priority
		     FROM json_each((SELECT ordering FROM target)) GROUP BY value
		 ), own AS MATERIALIZED (
		   SELECT li.uri, li.time_us, ${field('position')} AS position,
		          julianday(${field('addedAt')}) AS added,
		          ${field('creativeWorkType')} IN ('movie', 'tv_show')
		            AND TRIM(${id}) NOT GLOB '*[^0-9]*'
		            AND CAST(${id} AS INTEGER) BETWEEN 1 AND 9007199254740991 AS media
		     FROM ${items} li
		    WHERE li.did = ? AND ${field('listUri')} = ? AND ${visibleRecordSql('li')}
		 ), totals AS (
		   SELECT COUNT(*) AS total, MAX(1, CAST((COUNT(*) FILTER (WHERE media) + ? - 1) / ? AS INTEGER)) AS pages FROM own
		 ), bounds AS (
		   SELECT total, pages, (MIN(pages, ?) - 1) * ? AS start FROM totals
		 ), ranked AS (
		   SELECT own.uri, ROW_NUMBER() OVER (
		     ORDER BY explicit.priority NULLS LAST, own.position NULLS LAST,
		              CASE WHEN own.position IS NULL THEN own.added END DESC, own.time_us DESC, own.uri
		   ) AS n
		   FROM own LEFT JOIN explicit ON explicit.uri = own.uri WHERE own.media
		 )
		 SELECT target.rkey, target.cid, target.metadata, bounds.*, ranked.n, i.uri, i.record
		   FROM target CROSS JOIN bounds
		   LEFT JOIN ranked ON ranked.n <= 10 OR ranked.n BETWEEN start + 1 AND start + ?
		   LEFT JOIN ${items} i ON i.uri = ranked.uri
		  ORDER BY ranked.n`
		)
		.bind(uri, owner, owner, uri, size, size, page, size, size)
		.all<PageRow>();
	const first = results[0];
	if (!first) return null;
	const value: ListRecords.Record['value'] = JSON.parse(first.metadata);
	return {
		record: { uri, cid: first.cid, rkey: first.rkey, value },
		itemCount: first.total,
		currentPage: first.start / size + 1,
		totalPages: first.pages,
		rows: results.flatMap((row) => {
			if (!row.uri || !row.record) return [];
			const value: ListItems.Record['value'] = JSON.parse(row.record);
			return [
				{
					uri: row.uri,
					did: owner as ListItems.Record['did'],
					value,
					preview: row.n <= 10,
					onPage: row.n > first.start && row.n <= first.start + size
				}
			];
		})
	};
}
