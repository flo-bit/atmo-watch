import type { ImportListRef } from './plan';

/** A date without a time is stored as 12:00 UTC on that day. */
export function watchedAt(date: string) {
	return `${date.slice(0, 10)}T12:00:00.000Z`;
}

const TID_ALPHABET = '234567abcdefghijklmnopqrstuvwxyz';

function hash(value: string, seed: number) {
	let result = 0x811c9dc5 ^ seed;
	for (let index = 0; index < value.length; index++) {
		result ^= value.charCodeAt(index);
		result = Math.imul(result, 0x01000193);
	}
	return result >>> 0;
}

function rkeyOf(uri: string) {
	return uri.slice(uri.lastIndexOf('/') + 1);
}

/** The day a TID record key was made, or undefined for other keys. */
export function tidDate(rkey: string) {
	if (!/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/.test(rkey)) return undefined;
	let value = 0n;
	for (const char of rkey) value = (value << 5n) | BigInt(TID_ALPHABET.indexOf(char));
	const date = new Date(Number((value >> 10n) / 1000n));
	return Number.isNaN(date.getTime()) ? undefined : date.toISOString().slice(0, 10);
}

/**
 * The list a ref points to as an import made it: a new list, or an existing
 * one whose record key is the one an import gives a list of this name and
 * type (on the date the key holds). Undefined for any other list.
 */
export function importedList(list: ImportListRef): ImportListRef | undefined {
	if (!list.uri) return list;
	const rkey = rkeyOf(list.uri);
	const date = tidDate(rkey);
	if (!date) return undefined;
	const made = { name: list.name, date, ...(list.listType ? { listType: list.listType } : {}) };
	return importRkey({ kind: 'list', list: made }) === rkey ? made : undefined;
}

/**
 * A record key that is the same every time the same item is imported, so a
 * retried batch can't create a second copy. It is a valid TID on the item's
 * date, with the sub-second part and clock id taken from a hash of the item.
 * A film in a list an import made gets the same key whether the list is new
 * or was found again by a later run, so a re-run finishes the first one.
 * Shows get keys of their own; a movie's key is the same as before shows
 * could be imported.
 */
export function importRkey(
	item:
		| { kind: string; tmdbId: number; date: string; creativeWorkType?: string; occurrence?: number }
		| { kind: 'list'; list: ImportListRef }
		| { kind: 'listItem'; list: ImportListRef; tmdbId: number; creativeWorkType?: string }
) {
	let key: string;
	let date: string;
	if ('list' in item) {
		const made = item.kind === 'list' ? { ...item.list, uri: undefined } : importedList(item.list);
		const ref = made ?? item.list;
		const list = made ? `${ref.listType ?? ''}|${ref.name}|${ref.date}` : item.list.uri!;
		key =
			item.kind === 'list'
				? `list|${list}`
				: `listItem|${list}|${(item as { tmdbId: number }).tmdbId}`;
		date = ref.date;
	} else {
		key = `${item.kind}|${item.tmdbId}|${item.kind === 'review' ? item.date : ''}`;
		if (item.occurrence) key += `|${item.occurrence}`;
		date = item.date;
	}
	if ('creativeWorkType' in item && item.creativeWorkType === 'tv_show') key += '|tv_show';
	const micros = BigInt(Date.parse(watchedAt(date))) * 1000n + BigInt(hash(key, 1) % 1_000_000);
	let value = (micros << 10n) | BigInt(hash(key, 2) % 1024);
	let tid = '';
	for (let index = 0; index < 13; index++) {
		tid = TID_ALPHABET[Number(value & 31n)] + tid;
		value >>= 5n;
	}
	return tid;
}
