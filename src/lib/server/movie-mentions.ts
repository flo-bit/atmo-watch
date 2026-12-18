import { ensureInit } from './contrail/runtime';
import { moviePresenceSql, publisher } from './mentions';

// A layout hint only. Viewer-specific moderation and hydration stay in loadPosts.
export async function hasMovieMentions(db: D1Database | undefined, movieId: number) {
	const did = publisher();
	if (!db || !did) return false;
	try {
		if ((await ensureInit(db)).config.collections.mention?.repos?.[0] !== did) return false;
		return !!(await db.prepare(moviePresenceSql).bind(did, movieId).first());
	} catch {
		return false;
	}
}
