import { dev } from '$app/environment';
import { env } from '$env/dynamic/private';
import { atmo } from '@atmo-dev/reporting';
import { recordsTableName, visibleRecordSql, type Database } from '@atmo-dev/contrail';
import type { Confirm } from '@atmo-dev/reporting/server';
import { nativeKind } from './routes';

// Keep credentials and synthetic fixtures out of the live inbox, even when previews inherit vars.
export function enabled(origin: string) {
	return (
		!dev &&
		origin === 'https://atmo.watch' &&
		env.ORIGIN === origin &&
		env.WATCH_REPORTING === 'direct'
	);
}

export async function reportAccess(origin: string, did: string | null) {
	if (!enabled(origin)) return null;
	let granted = false;
	if (did) {
		try {
			const { atproto } = await import('$lib/atproto');
			const snapshot = await atproto.api.getPermissions();
			if (snapshot.did !== did) return null;
			granted = atmo.granted(snapshot.grantedScope);
		} catch {
			return null;
		}
	}
	return { granted, version: atmo.version };
}

/** Indexed, currently visible public revision only. No fetching caller-provided addresses. */
export function confirmNative(db: Database): Confirm {
	return async (subject, ref) => {
		const kind = nativeKind(ref.collection);
		if (!kind) return false;
		return Boolean(
			await db
				.prepare(
					`SELECT 1 FROM ${recordsTableName(kind)} r
			 WHERE r.uri = ? AND r.did = ? AND r.rkey = ? AND r.cid = ?
			 AND json_extract(r.record, '$.$type') = ? AND ${visibleRecordSql('r')}`
				)
				.bind(subject.uri, ref.did, ref.rkey, subject.cid, ref.collection)
				.first()
		);
	};
}
