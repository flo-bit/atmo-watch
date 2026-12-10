import { isCanonicalResourceUri } from '@atcute/lexicons/syntax';
import { getDialect, recordsTableName, visibleRecordSql, type Database } from '@atmo-dev/contrail';

export const MAX_SUBJECTS = 100;
const DID_PATTERN = /^did:[a-z]+:[a-zA-Z0-9._:%-]{1,2048}$/;

function invalid(message: string) {
	return Response.json({ error: 'InvalidRequest', message }, { status: 400 });
}

/**
 * `watch.atmo.like.getViewerLikes`: which of the given records one person
 * liked. Reads only that person's likes of those records, through the
 * `subjectUri` index, instead of hydrating everyone's likes (and their
 * profiles) to find one.
 */
export async function viewerLikesResponse(db: Database, params: URLSearchParams) {
	const actor = params.get('actor') ?? '';
	if (!DID_PATTERN.test(actor)) return invalid('actor must be a DID');
	const requested = params.getAll('subjectUris');
	if (requested.length > MAX_SUBJECTS) return invalid(`At most ${MAX_SUBJECTS} subjectUris`);
	if (!requested.every((uri) => isCanonicalResourceUri(uri))) {
		return invalid('subjectUris must be record AT URIs');
	}
	const subjects = [...new Set(requested)];
	if (!subjects.length) return Response.json({ likes: [] });

	const subjectUri = getDialect(db).jsonExtract('l.record', 'subjectUri');
	const result = await db
		.prepare(
			`SELECT l.uri, ${subjectUri} AS subject_uri
			   FROM ${recordsTableName('like')} l
			  WHERE ${subjectUri} IN (SELECT value FROM json_each(?))
			    AND l.did = ? AND l.cid IS NOT NULL AND l.record IS NOT NULL
			    AND ${visibleRecordSql('l')}
			  ORDER BY l.time_us DESC`
		)
		.bind(JSON.stringify(subjects), actor)
		.all<{ uri: string; subject_uri: string }>();
	return Response.json({
		likes: result.results.map((row) => ({ uri: row.uri, subjectUri: row.subject_uri }))
	});
}
