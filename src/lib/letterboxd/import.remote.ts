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

const expectedDid = v.pipe(v.string(), v.maxLength(2048));

function requireSession(destination: string) {
	const { locals, platform } = getRequestEvent();
	if (platform?.env.LETTERBOXD_IMPORTS_ENABLED !== 'true')
		error(503, 'Letterboxd imports are paused. Try again later.');
	if (!locals.client || !locals.did) error(401, 'Log in to import');
	if (locals.did !== destination) error(409, 'Sign back in to the original account to import.');
	const db = platform?.env.DB;
	if (!db) error(503, 'Import history is unavailable. Try again later.');
	return { client: locals.client, did: locals.did, ledger: d1Ledger(db) };
}

const filmSchema = v.object({
	name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500)),
	year: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1800), v.maxValue(3000)))
});

const dateSchema = v.pipe(v.string(), v.regex(/^\d{4}-\d{2}-\d{2}$/));
const posterUrlSchema = v.optional(
	v.pipe(v.string(), v.url(), v.startsWith('https://image.tmdb.org/t/p/'), v.maxLength(2048))
);
const RKEY = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/;
const tmdbIdSchema = v.pipe(v.number(), v.integer(), v.minValue(1));

const replacesSchema = v.optional(
	v.object({
		collection: v.picklist(['review', 'listItem']),
		rkey: v.pipe(v.string(), v.regex(RKEY)),
		tmdbId: tmdbIdSchema,
		creativeWorkType: v.pipe(v.string(), v.maxLength(50)),
		fingerprint: v.pipe(v.string(), v.maxLength(40))
	})
);

const sourceSchema = v.pipe(v.string(), v.regex(/^[A-Za-z0-9:~-]{1,140}$/));
const mediaEntries = {
	source: sourceSchema,
	tmdbId: tmdbIdSchema,
	creativeWorkType: v.optional(v.literal('tv_show')),
	title: v.pipe(v.string(), v.maxLength(1000)),
	posterUrl: posterUrlSchema,
	date: dateSchema
};

/** An `itemOrder` entry: an item URI, a movie's TMDB id or `tv_show:<id>`. */
const orderEntrySchema = v.union([
	tmdbIdSchema,
	v.pipe(v.string(), v.regex(/^tv_show:\d{1,10}$/)),
	v.pipe(v.string(), v.startsWith('at://'), v.maxLength(500))
]);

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
		tags: v.pipe(v.array(v.pipe(v.string(), v.maxLength(200))), v.maxLength(100)),
		replaces: replacesSchema
	}),
	v.object({
		kind: v.picklist(['watched', 'watchlist', 'liked']),
		...mediaEntries,
		replaces: replacesSchema
	}),
	v.object({
		kind: v.literal('rating'),
		...mediaEntries,
		rkey: v.pipe(v.string(), v.regex(RKEY)),
		rating: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(10)),
		from: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(10)),
		fingerprint: v.pipe(v.string(), v.maxLength(40))
	}),
	v.object({
		kind: v.literal('list'),
		source: v.optional(v.literal('favorites')),
		list: listRefSchema,
		description: v.pipe(v.string(), v.maxLength(500)),
		tags: v.pipe(v.array(v.pipe(v.string(), v.maxLength(50))), v.maxLength(100)),
		itemOrder: v.pipe(v.array(orderEntrySchema), v.maxLength(MAX_LIST_ITEMS)),
		replaced: v.optional(
			v.pipe(
				v.array(
					v.object({
						uri: v.pipe(v.string(), v.startsWith('at://'), v.maxLength(500)),
						entry: orderEntrySchema
					})
				),
				v.maxLength(MAX_LIST_ITEMS)
			)
		)
	}),
	v.object({
		kind: v.literal('listItem'),
		...mediaEntries,
		list: listRefSchema,
		note: v.pipe(v.string(), v.maxLength(5000)),
		replaces: replacesSchema
	})
]);

export const matchLetterboxdFilms = command(
	v.object({ expectedDid, films: v.pipe(v.array(filmSchema), v.maxLength(MATCH_BATCH_SIZE)) }),
	async ({ expectedDid, films }) => {
		requireSession(expectedDid);
		return matchFilms(films);
	}
);

export const loadImportState = command(v.object({ expectedDid }), async ({ expectedDid }) => {
	const { client, did, ledger } = requireSession(expectedDid);
	try {
		return await loadExistingState(client, did, ledger);
	} catch (cause) {
		if (cause instanceof ImportError) error(cause.status, cause.message);
		throw cause;
	}
});

export const importLetterboxdBatch = command(
	v.object({
		expectedDid,
		items: v.pipe(v.array(itemSchema), v.minLength(1), v.maxLength(IMPORT_BATCH_SIZE))
	}),
	async ({ expectedDid, items }) => {
		const { client, did, ledger } = requireSession(expectedDid);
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

/** Remembers records an earlier import wrote (see `ImportPlan.known`). */
export const rememberImported = command(
	v.object({
		expectedDid,
		keys: v.pipe(v.array(v.pipe(v.string(), v.regex(RKEY))), v.maxLength(REMEMBER_BATCH_SIZE))
	}),
	async ({ expectedDid, keys }) => {
		const { did, ledger } = requireSession(expectedDid);
		await ledger.add(did, keys);
	}
);
