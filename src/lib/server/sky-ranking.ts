import { publicEngagement } from './bluesky';
import { ensureInit } from './contrail/runtime';
import { publisher, recentMentions, type MentionRef } from './mentions';

type Candidate = Awaited<ReturnType<typeof recentMentions>>[number] & { score: number };

// Soft penalties keep the front page varied without excluding small catalogues.
export function diversify(candidates: Candidate[]) {
	const authors = new Map<string, number>();
	const movies = new Map<number, number>();
	const refs: MentionRef[] = [];
	while (candidates.length && refs.length < 100) {
		let best = -1,
			index = 0;
		for (const [i, { row, score }] of candidates.entries()) {
			const adjusted =
				score / ((1 + (authors.get(row.author) ?? 0)) ** 2 * (1 + (movies.get(row.tmdbId) ?? 0)));
			if (adjusted > best) {
				best = adjusted;
				index = i;
			}
		}
		const [{ row, ref }] = candidates.splice(index, 1);
		authors.set(row.author, (authors.get(row.author) ?? 0) + 1);
		movies.set(row.tmdbId, (movies.get(row.tmdbId) ?? 0) + 1);
		refs.push(ref);
	}
	return refs;
}

export async function refreshPopular(db: D1Database) {
	const did = publisher();
	if (!did || (await ensureInit(db)).config.collections.mention?.repos?.[0] !== did) return;
	const now = Date.now();
	// Atomic single-flight across Workers. Successful snapshots live for 30 min;
	// a failed attempt keeps the old list and can retry after five minutes.
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS watch_sky_popular (
		id INTEGER PRIMARY KEY CHECK(id=1), publisher TEXT NOT NULL, attempted INTEGER NOT NULL,
		updated INTEGER NOT NULL DEFAULT 0, refs TEXT NOT NULL DEFAULT '[]')`
		)
		.run();
	const claim = await db
		.prepare(
			`INSERT INTO watch_sky_popular(id,publisher,attempted) VALUES(1,?1,?2)
		ON CONFLICT(id) DO UPDATE SET attempted=?2,
			updated=CASE WHEN publisher=?1 THEN updated ELSE 0 END,
			refs=CASE WHEN publisher=?1 THEN refs ELSE '[]' END, publisher=?1
		WHERE publisher<>?1 OR (updated<=?2-1800000 AND attempted<=?2-300000)
		RETURNING id`
		)
		.bind(did, now)
		.first();
	if (!claim) return;
	const rows = await recentMentions(db, did, now);
	const candidates: Candidate[] = [];
	// At most twelve public requests, three at a time, each with a 3.5s timeout.
	for (let start = 0; start < rows.length; start += 75) {
		const wave = await Promise.all(
			[0, 25, 50].map(async (offset) => {
				const batch = rows.slice(start + offset, start + offset + 25);
				if (!batch.length) return [];
				const counts = await publicEngagement(
					db,
					batch.map((item) => item.row)
				);
				return batch.flatMap((item, i) => {
					const engagement = counts[i];
					if (engagement === undefined || !Number.isFinite(engagement) || engagement < 0) return [];
					const hours = (now - Date.parse(item.row.subjectCreatedAt)) / 3600000;
					return [{ ...item, score: (1 + Math.log1p(engagement)) / (1 + hours / 36) }];
				});
			})
		);
		candidates.push(...wave.flat());
	}
	if (rows.length && !candidates.length) throw new Error('No visible public reviews');
	const refs = diversify(candidates);
	await db
		.prepare(
			'UPDATE watch_sky_popular SET refs=?1,updated=?2 WHERE id=1 AND publisher=?3 AND attempted=?2'
		)
		.bind(JSON.stringify(refs), now, did)
		.run();
}
