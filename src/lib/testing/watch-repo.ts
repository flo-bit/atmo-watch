import { vi } from 'vitest';
import { createTID } from '@svelte-atproto/oauth/helper';

export const did = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
export const date = '2025-03-05T12:00:00.000Z';
export const APPLY = 'com.atproto.repo.applyWrites';
type Value = Record<string, unknown>;
export type Row = { uri: string; cid: string; value: Value };
type Write = { collection: string; rkey: string; $type: string; value?: Value };
let counter = 0;
function cid() {
	const suffix = (++counter)
		.toString(32)
		.replace(/./g, (digit) => 'abcdefghijklmnopqrstuvwxyz234567'[parseInt(digit, 32)]);
	return 'bafyreia' + suffix.padStart(51, 'a');
}

/** Snapshot-returning PDS fake. Commits once, never exposes half a batch. */
export class WatchRepo {
	rows = new Map<string, Row>();
	head = cid();
	size = 100;
	seed(collection: string, value: Value): Row {
		const uri = `at://${did}/${collection}/${createTID()}`;
		const row = { uri, cid: cid(), value: { $type: collection, ...value } };
		this.rows.set(uri, row);
		this.head = cid();
		return row;
	}
	all(collection: string) {
		return [...this.rows.values()].filter((r) => r.value.$type === collection);
	}
	page = (method: string, { params }: { params: { collection?: string; cursor?: string } }) => {
		if (method === 'com.atproto.sync.getLatestCommit')
			return { ok: true, data: { cid: this.head } };
		if (method !== 'com.atproto.repo.listRecords' || !params.collection) throw new Error(method);
		const rows = this.all(params.collection);
		const start = Number(params.cursor ?? 0);
		return {
			ok: true,
			data: {
				records: structuredClone(rows.slice(start, start + this.size)),
				cursor: rows.length > start + this.size ? String(start + this.size) : undefined
			}
		};
	};
	apply = (
		method: string,
		{ input }: { input: { repo: string; swapCommit: string; writes: Write[] } }
	) => {
		if (method !== APPLY || input.repo !== did) throw new Error('unexpected write');
		if (input.swapCommit !== this.head)
			return { ok: false, status: 400, data: { error: 'InvalidSwap' } };
		const next = new Map(this.rows);
		const results = input.writes.map((write) => {
			const uri = `at://${did}/${write.collection}/${write.rkey}`;
			if (next.has(uri) === write.$type.endsWith('#create')) throw new Error('wrong write kind');
			const $type = `${write.$type}Result`;
			if (write.$type.endsWith('#delete')) {
				next.delete(uri);
				return { $type };
			}
			if (!write.value) throw new Error('missing record');
			const row = { uri, cid: cid(), value: write.value };
			next.set(uri, row);
			return { $type, uri, cid: row.cid };
		});
		this.rows = next;
		this.head = cid();
		return { ok: true, data: { commit: { cid: this.head }, results } };
	};
	get = vi.fn<
		(method: string, options: Parameters<typeof this.page>[1] & { signal: AbortSignal }) => unknown
	>(this.page);
	post = vi.fn<
		(method: string, options: Parameters<typeof this.apply>[1] & { signal: AbortSignal }) => unknown
	>(this.apply);
}
