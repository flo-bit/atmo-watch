import { command, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import * as v from 'valibot';
import {
	ImportError,
	loadExistingState,
	matchFilms,
	RateLimitedOr,
	writeImportBatch
} from './import.server';
import { d1Ledger } from './ledger.server';
import { IMPORT_BATCH_SIZE, MATCH_BATCH_SIZE, MAX_LIST_ITEMS, REMEMBER_BATCH_SIZE } from './plan';

function requireSession() {
	const { locals, platform } = getRequestEvent();
	if (!locals.client || !locals.did) error(401, 'Log in to import');
	const db = platform?.env.DB;
	return { client: locals.client, did: locals.did, ledger: db ? d1Ledger(db) : undefined };
}

const filmSchema = v.object({
	name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500)),
	year: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1800), v.maxValue(3000)))
});

const dateSchema = v.pipe(v.string(), v.regex(/^\d{4}-\d{2}-\d{2}$/));
const posterUrlSchema = v.optional(
	v.pipe(v.string(), v.url(), v.startsWith('https://image.tmdb.org/t/p/'), v.maxLength(2048))
);
const mediaEntries = {
	tmdbId: v.pipe(v.number(), v.integer(), v.minValue(1)),
	title: v.pipe(v.string(), v.maxLength(1000)),
	posterUrl: posterUrlSchema,
	date: dateSchema
};

const listRefSchema = v.object({
	name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100)),
	date: dateSchema,
	listType: v.optional(v.literal('favorites')),
	uri: v.optional(v.pipe(v.string(), v.maxLength(500)))
});

const itemSchema = v.variant('kind', [
	v.object({
		kind: v.literal('review'),
		...mediaEntries,
		rating: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(10)),
		isRevisit: v.boolean(),
		text: v.pipe(v.string(), v.maxLength(100_000)),
		tags: v.pipe(v.array(v.pipe(v.string(), v.maxLength(200))), v.maxLength(100))
	}),
	v.object({ kind: v.picklist(['watched', 'watchlist', 'liked']), ...mediaEntries }),
	v.object({
		kind: v.literal('list'),
		list: listRefSchema,
		description: v.pipe(v.string(), v.maxLength(500)),
		tags: v.pipe(v.array(v.pipe(v.string(), v.maxLength(50))), v.maxLength(100)),
		itemOrder: v.pipe(
			v.array(
				v.union([
					v.pipe(v.number(), v.integer(), v.minValue(1)),
					v.pipe(v.string(), v.startsWith('at://'), v.maxLength(500))
				])
			),
			v.maxLength(MAX_LIST_ITEMS)
		)
	}),
	v.object({
		kind: v.literal('listItem'),
		...mediaEntries,
		list: listRefSchema,
		note: v.pipe(v.string(), v.maxLength(5000))
	})
]);

export const matchLetterboxdFilms = command(
	v.pipe(v.array(filmSchema), v.maxLength(MATCH_BATCH_SIZE)),
	async (films) => {
		requireSession();
		return matchFilms(films);
	}
);

export const loadImportState = command(async () => {
	const { client, did, ledger } = requireSession();
	try {
		return await loadExistingState(client, did, ledger);
	} catch (cause) {
		if (cause instanceof ImportError) error(cause.status, cause.message);
		throw cause;
	}
});

export const importLetterboxdBatch = command(
	v.pipe(v.array(itemSchema), v.minLength(1), v.maxLength(IMPORT_BATCH_SIZE)),
	async (items) => {
		const { client, did, ledger } = requireSession();
		try {
			return { ok: true as const, ...(await writeImportBatch(client, did, items, ledger)) };
		} catch (cause) {
			if (cause instanceof RateLimitedOr && cause.retryAfter !== undefined) {
				return { ok: false as const, retryAfter: cause.retryAfter };
			}
			if (cause instanceof ImportError) error(cause.status, cause.message);
			throw cause;
		}
	}
);

const RKEY = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/;

/** Remembers records an earlier import wrote (see `ImportPlan.known`). */
export const rememberImported = command(
	v.pipe(v.array(v.pipe(v.string(), v.regex(RKEY))), v.maxLength(REMEMBER_BATCH_SIZE)),
	async (keys) => {
		const { did, ledger } = requireSession();
		await ledger?.add(did, keys);
	}
);
