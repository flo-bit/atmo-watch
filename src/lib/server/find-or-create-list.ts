/** The record key of a list URI; TIDs sort by creation time. */
function rkeyOf(uri: string) {
	return uri.slice(uri.lastIndexOf('/') + 1);
}

/** `lists` oldest first (by record key, which is a TID for lists made by apps). */
export function oldestFirst<T extends { uri: string }>(lists: T[]): T[] {
	return [...lists].sort((left, right) => {
		const a = rkeyOf(left.uri);
		const b = rkeyOf(right.uri);
		return a < b ? -1 : a > b ? 1 : 0;
	});
}

/**
 * Finds a list or creates it, safe against another request doing the same
 * at once (a heart pressed during an import, two tabs): the lists are read
 * again right before creating, and again after, and `pick` decides between
 * them. `pick` must choose the same list from the same lists every time
 * (oldest first, say), so concurrent requests settle on one list and the
 * next request creates none.
 */
export async function findOrCreateList<T extends { uri: string }>({
	known,
	load,
	pick,
	create
}: {
	/** Lists read earlier in this request; read again before creating. */
	known?: T[];
	load: () => Promise<T[]>;
	pick: (lists: T[]) => T | undefined;
	create: () => Promise<T>;
}): Promise<T> {
	const found = known ? pick(known) : undefined;
	if (found) return found;
	const fresh = pick(await load());
	if (fresh) return fresh;
	const created = await create();
	return pick(await load()) ?? created;
}
