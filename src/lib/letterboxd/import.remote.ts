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
import { IMPORT_BATCH_SIZE, MATCH_BATCH_SIZE } from './plan';

const expectedDid = v.pipe(v.string(), v.maxLength(2048));

function requireSession(destination: string) {
	const { locals } = getRequestEvent();
	if (!locals.client || !locals.did) error(401, 'Log in to import');
	if (locals.did !== destination) error(409, 'Sign back in to the original account to import.');
	return { client: locals.client, did: locals.did };
}

const filmSchema = v.object({
	name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500)),
	year: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1800), v.maxValue(3000)))
});

const dateSchema = v.pipe(v.string(), v.regex(/^\d{4}-\d{2}-\d{2}$/));
const posterUrlSchema = v.optional(
	v.pipe(v.string(), v.url(), v.startsWith('https://image.tmdb.org/t/p/'), v.maxLength(2048))
);
const tmdbIdSchema = v.pipe(v.number(), v.integer(), v.minValue(1));

const mediaEntries = {
	tmdbId: tmdbIdSchema,
	creativeWorkType: v.optional(v.literal('tv_show')),
	title: v.pipe(v.string(), v.maxLength(1000)),
	posterUrl: posterUrlSchema,
	date: dateSchema
};

const listRefSchema = v.object({
	name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100)),
	date: dateSchema,
	listType: v.optional(v.literal('favorites')),
	uri: v.optional(v.pipe(v.string(), v.maxLength(500))),
	keepUnordered: v.optional(v.literal(true))
});

const itemSchema = v.variant('kind', [
	v.object({
		kind: v.literal('review'),
		occurrence: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
		...mediaEntries,
		rating: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(10)),
		isRevisit: v.boolean(),
		text: v.pipe(v.string(), v.maxLength(100_000)),
		tags: v.pipe(v.array(v.pipe(v.string(), v.maxLength(200))), v.maxLength(100))
	}),
	v.object({
		kind: v.picklist(['watched', 'watchlist', 'liked']),
		diary: v.optional(v.literal(true)),
		occurrence: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
		...mediaEntries
	}),
	v.object({
		kind: v.literal('list'),
		list: listRefSchema,
		description: v.pipe(v.string(), v.maxLength(500)),
		tags: v.pipe(v.array(v.pipe(v.string(), v.maxLength(50))), v.maxLength(100))
	}),
	v.object({
		kind: v.literal('listItem'),
		...mediaEntries,
		list: listRefSchema,
		note: v.pipe(v.string(), v.maxLength(5000))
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
	const { client, did } = requireSession(expectedDid);
	try {
		return await loadExistingState(client, did);
	} catch (cause) {
		if (cause instanceof RateLimitedOr && cause.retryAfter !== undefined)
			return { retryAfter: cause.retryAfter };
		if (cause instanceof ImportError) error(cause.status, cause.message);
		throw cause;
	}
});

export const importLetterboxdBatch = command(
	v.object({
		expectedDid,
		head: v.pipe(v.string(), v.maxLength(128)),
		items: v.pipe(v.array(itemSchema), v.minLength(1), v.maxLength(IMPORT_BATCH_SIZE))
	}),
	async ({ expectedDid, head, items }) => {
		const { client, did } = requireSession(expectedDid);
		try {
			return { ok: true as const, ...(await writeImportBatch(client, did, items, head)) };
		} catch (cause) {
			if (cause instanceof RateLimitedOr && cause.retryAfter !== undefined) {
				return { ok: false as const, retryAfter: cause.retryAfter };
			}
			if (cause instanceof ImportError) error(cause.status, cause.message);
			throw cause;
		}
	}
);
