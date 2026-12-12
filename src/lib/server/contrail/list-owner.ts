import {
	extractSelfLabels,
	getDialect,
	recordsTableName,
	visibleRecordSql,
	type Database,
	type RecordRow
} from '@atmo-dev/contrail';

/**
 * A Popfeed list item names its list only by `listUri`, so anyone can write an
 * item that points at someone else's list. Only items by the list's owner (the
 * DID in its at-URI) belong to it. Contrail joins items to lists by `listUri`
 * alone: its `items` hydration, its stored `itemsCount` and
 * `listItem.listRecords?listUri=` all include other accounts' items.
 *
 * This fixes those answers as they are read, for the app's own reads and the
 * public XRPC endpoints alike, so nothing stored has to change:
 *
 * - `list.listRecords` and `list.getRecord`: `items` and `itemsCount` hold the
 *   owner's items only, and `itemsCountMin` applies to that count.
 *   `sort=itemsCount` still orders by Contrail's stored count.
 * - `listItem.listRecords?listUri=`: the owner's items only.
 * - `listItem.listRecords` and `listItem.getRecord` with `hydrateList`: an item
 *   only carries its `list` when both have the same author.
 */
export async function withOwnListItems(
	request: Request,
	db: Database,
	next: (request: Request) => Promise<Response>
): Promise<Response> {
	const url = new URL(request.url);
	// Contrail's router decodes the path, so `list%2ElistRecords` would reach the
	// method without matching below. No method name contains '%'.
	if (url.pathname.includes('%')) {
		return Response.json({ error: 'InvalidRequest', message: 'Invalid method' }, { status: 400 });
	}
	if (request.method !== 'GET' && request.method !== 'HEAD') return next(request);
	switch (url.pathname) {
		case '/xrpc/watch.atmo.list.listRecords':
			return lists(request, url, db, next, 'page');
		case '/xrpc/watch.atmo.list.getRecord':
			return lists(request, url, db, next, 'record');
		case '/xrpc/watch.atmo.listItem.listRecords':
			return items(request, url, next, 'page');
		case '/xrpc/watch.atmo.listItem.getRecord':
			return items(request, url, next, 'record');
		default:
			return next(request);
	}
}

/** The repository DID of an at-URI; `undefined` when its authority is not a DID. */
export function uriOwner(uri: string) {
	return /^at:\/\/(did:[a-z]+:[a-zA-Z0-9._:%-]+)\//.exec(uri)?.[1];
}

const LIST_ITEM_COLLECTION = 'social.popfeed.feed.listItem';
const MAX_HYDRATE = 50;

// Contrail's record formatter is internal. Keep the public envelope (including
// author-declared labels), not the raw SQL columns or the index timestamp.
export type FormattedRecord = Pick<
	RecordRow,
	'uri' | 'did' | 'rkey' | 'cid' | 'time_us' | 'collection'
> & {
	value: unknown;
	[key: string]: unknown;
};

function formatItem({
	uri,
	did,
	rkey,
	cid,
	time_us,
	record
}: Omit<RecordRow, 'collection'>): FormattedRecord {
	let value: unknown = null;
	if (record) {
		try {
			value = JSON.parse(record);
		} catch {
			value = record;
		}
	}
	const selfLabels = extractSelfLabels(value);
	return {
		uri,
		did,
		rkey,
		cid,
		time_us,
		collection: LIST_ITEM_COLLECTION,
		value,
		...(selfLabels.length ? { selfLabels } : {})
	};
}

type Shape = 'page' | 'record';
type Body = { records?: FormattedRecord[] };

/** As Contrail reads `hydrateItems`: a positive integer, at most 50; else none. */
function hydrateLimit(value: string | null) {
	const limit = Number.parseInt(value ?? '', 10);
	return Number.isNaN(limit) || limit <= 0 ? 0 : Math.min(limit, MAX_HYDRATE);
}

/**
 * The records of an answer to correct, or the answer to pass on as it is: an
 * error, or a body that is not a page or record. The body is read once.
 */
async function readRecords(
	response: Response,
	shape: Shape
): Promise<{ body: object; records: FormattedRecord[] } | { unchanged: Response }> {
	if (!response.ok) return { unchanged: response };
	const text = await response.text();
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		body = undefined;
	}
	if (body && typeof body === 'object') {
		if (shape === 'record') return { body, records: [body as FormattedRecord] };
		const records = (body as Body).records;
		if (Array.isArray(records)) return { body, records };
	}
	return { unchanged: new Response(text || null, response) };
}

function respond(body: unknown, response: Response) {
	const headers = new Headers(response.headers);
	headers.delete('content-length');
	return Response.json(body, { status: response.status, headers });
}

async function lists(
	request: Request,
	url: URL,
	db: Database,
	next: (request: Request) => Promise<Response>,
	shape: Shape
) {
	const hydrate = hydrateLimit(url.searchParams.get('hydrateItems'));
	const countMin = Number.parseInt(url.searchParams.get('itemsCountMin') ?? '', 10);
	// Contrail would hydrate other accounts' items (and add their profiles).
	url.searchParams.delete('hydrateItems');

	const response = await next(new Request(url, request));
	const read = await readRecords(response, shape);
	if ('unchanged' in read) return read.unchanged;

	const own = await ownItems(db, read.records, hydrate);
	for (const record of read.records) {
		const found = own.get(record.uri);
		// Like Contrail, leave out a count of 0 and an empty `items`.
		if (found) record.itemsCount = found.total;
		else delete record.itemsCount;
		if (found?.items.length) record.items = found.items;
		else delete record.items;
	}
	if (shape === 'page' && !Number.isNaN(countMin)) {
		// Contrail filtered by its stored count, which is never below the owner's.
		(read.body as Body).records = read.records.filter(
			(record) => ((record.itemsCount as number | undefined) ?? 0) >= countMin
		);
	}
	return respond(read.body, response);
}

/**
 * Per list, how many visible items its owner wrote into it, and the newest
 * `hydrate` of them, newest first as Contrail hydrates. Items backfilled
 * together share a `time_us`; among those the newest record key comes first,
 * the order Contrail's own hydration gives them (the order they were fetched).
 *
 * Each list's items are found through `idx_watch_listItem_did_media`
 * (`did`, `listUri`). Newer SQLite answers the count from the index alone;
 * D1's SQLite (3.47) also reads each item's row. Only the hydrated records are
 * returned.
 *
 * Contrail would label the items it hydrates. Watch configures no labelers,
 * and the `items` relation has no `groupBy`; the tests check both.
 */
async function ownItems(db: Database, lists: FormattedRecord[], hydrate: number) {
	const result = new Map<string, { total: number; items: FormattedRecord[] }>();
	if (lists.length === 0) return result;

	const table = recordsTableName('listItem');
	const listUri = getDialect(db).jsonExtract('li.record', 'listUri');
	const rows = await db
		.prepare(
			// SQLite (D1) only: `json_each` and JSON paths. The `listUri` expression
			// comes from the dialect to match the index expression exactly. The
			// lists go in as one JSON array, under D1's bound-parameter limit.
			`WITH lists AS (
			   SELECT json_extract(value, '$[0]') AS uri, json_extract(value, '$[1]') AS did
			     FROM json_each(?)
			 ),
			 own AS (
			   SELECT lists.uri AS list_uri, li.uri AS item_uri,
			          ROW_NUMBER() OVER (PARTITION BY lists.uri ORDER BY li.time_us DESC, li.uri DESC) AS position,
			          COUNT(*) OVER (PARTITION BY lists.uri) AS total
			     FROM lists
			     JOIN ${table} li ON li.did = lists.did AND ${listUri} = lists.uri
			    WHERE ${visibleRecordSql('li')}
			 )
			 SELECT own.list_uri, own.total,
			        i.uri, i.did, i.rkey, i.cid, i.record, i.time_us, i.indexed_at
			   FROM own
			   LEFT JOIN ${table} i ON i.uri = own.item_uri AND own.position <= ?
			  WHERE own.position <= MAX(?, 1)
			  ORDER BY own.list_uri, own.position`
		)
		.bind(JSON.stringify(lists.map((list) => [list.uri, list.did])), hydrate, hydrate)
		.all<
			{ list_uri: string; total: number } & Omit<RecordRow, 'collection' | 'uri'> & {
					uri: string | null;
				}
		>();

	for (const { list_uri, total, ...row } of rows.results) {
		let entry = result.get(list_uri);
		if (!entry) result.set(list_uri, (entry = { total, items: [] }));
		if (row.uri !== null) {
			entry.items.push(formatItem({ ...row, uri: row.uri }));
		}
	}
	return result;
}

async function items(
	request: Request,
	url: URL,
	next: (request: Request) => Promise<Response>,
	shape: Shape
) {
	// Contrail ignores an empty filter, so an empty `listUri` asks about no list.
	const listUri = (shape === 'page' && url.searchParams.get('listUri')) || null;
	const hydrateList = ['true', '1'].includes(url.searchParams.get('hydrateList') ?? '');
	if (listUri === null && !hydrateList) return next(request);

	const owner = listUri === null ? undefined : uriOwner(listUri);
	if (listUri !== null) {
		const actor = url.searchParams.get('actor') || url.searchParams.get('did');
		// Nobody but its owner has items in a list. A handle URI names no indexed list.
		if (!owner || (actor?.startsWith('did:') && actor !== owner)) {
			return Response.json({ records: [] });
		}
		// Read the owner's items only, so other accounts' can't crowd them off a page.
		if (!actor) url.searchParams.set('actor', owner);
	}

	const response = await next(new Request(url, request));
	const read = await readRecords(response, shape);
	if ('unchanged' in read) return read.unchanged;

	for (const record of read.records) {
		const list = record.list as { did?: unknown } | undefined;
		if (list && list.did !== record.did) delete record.list;
	}
	if (owner) {
		(read.body as Body).records = read.records.filter((record) => record.did === owner);
	}
	return respond(read.body, response);
}
