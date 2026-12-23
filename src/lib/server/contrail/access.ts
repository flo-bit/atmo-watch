import { activeHiddenSql, type Database } from '@atmo-dev/contrail';
import { atmo } from '@atmo-dev/reporting';

// moderation_hidden also includes account lifecycle, !hide and record-only actions.
// Only the explicitly trusted team's current account takedown denies signed-in access.
export async function takenDown(db: Database, did: string) {
	return Boolean(
		await db
			.prepare(
				`SELECT 1 FROM moderation_actions a
		 JOIN moderation_sources s ON s.did = a.src AND s.moderator = 1
		 WHERE a.subject = ? AND a.src = ? AND a.action = '!takedown'
		 AND a.cid IS NULL AND ${activeHiddenSql('a')} LIMIT 1`
			)
			.bind(did, atmo.group)
			.first()
	);
}

export function restricted(status: 403 | 503) {
	const message =
		status === 403
			? 'This account cannot use Watch. To appeal, email reports@atmo.social.'
			: 'Watch cannot check account access right now. Try again later.';
	return new Response(
		`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Watch</title><p>${message}</p><form method="post" action="/oauth/logout"><button>Sign out</button></form></html>`,
		{
			status,
			headers: { 'cache-control': 'private, no-store', 'content-type': 'text/html; charset=utf-8' }
		}
	);
}
