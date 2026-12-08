import { command, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import type { Client } from '@atcute/client';
import type { Did } from '@atcute/lexicons';
import * as v from 'valibot';
import { contrail } from '$lib/contrail-client.server';
import { getMediaArtworkEditor } from '$lib/tmdb.server';

const PROFILE_COLLECTION = 'social.popfeed.actor.profile' as const;
const PROFILE_RKEY = 'self';
/** The lexicon's `banner` limits. */
const MAX_BANNER_SIZE = 1_000_000;
const BANNER_TYPES = new Set(['image/jpeg', 'image/png']);
/** Largest first; smaller TMDB renditions are the fallback when one is over the limit. */
const BANNER_SIZES = ['w1280', 'w780'] as const;

const mediaSchema = v.object({
	creativeWorkType: v.picklist(['movie', 'tv_show']),
	tmdbId: v.pipe(v.number(), v.integer(), v.minValue(1))
});

const coverSchema = v.object({
	...mediaSchema.entries,
	path: v.pipe(v.string(), v.maxLength(200), v.regex(/^\/[\w-]+\.(?:jpg|jpeg|png)$/))
});

type ProfileValue = Record<string, unknown>;
type StoredProfile = { cid: string; value: ProfileValue } | null;

function withoutBanner(value: ProfileValue) {
	const rest = { ...value };
	delete rest.banner;
	delete rest.bannerUrl;
	return rest;
}

function responseMessage(data: unknown, fallback: string) {
	if (data && typeof data === 'object' && 'message' in data && typeof data.message === 'string') {
		return data.message;
	}
	return fallback;
}

function requireSession() {
	const { locals } = getRequestEvent();
	if (!locals.client || !locals.did) error(401, 'Log in to change your cover');
	return { client: locals.client, did: locals.did };
}

async function loadBackdropPaths(media: v.InferOutput<typeof mediaSchema>) {
	try {
		const editor = await getMediaArtworkEditor(media.tmdbId, media.creativeWorkType);
		return editor.backdrops.flatMap((image) => (image.source === 'tmdb' ? [image.path] : []));
	} catch {
		error(502, 'Could not load backdrops');
	}
}

async function loadProfile(client: Client, did: Did): Promise<StoredProfile> {
	const response = await client.get('com.atproto.repo.getRecord', {
		params: { repo: did, collection: PROFILE_COLLECTION, rkey: PROFILE_RKEY }
	});
	if (!response.ok) {
		if (response.data && 'error' in response.data && response.data.error === 'RecordNotFound') {
			return null;
		}
		error(response.status, responseMessage(response.data, 'Could not load your profile'));
	}
	const value = response.data.value as ProfileValue;
	if (!response.data.cid || !value || typeof value !== 'object') {
		error(502, 'Your profile record is invalid');
	}
	return { cid: response.data.cid, value };
}

async function downloadBackdrop(path: string) {
	for (const size of BANNER_SIZES) {
		let response: Response;
		try {
			response = await fetch(`https://image.tmdb.org/t/p/${size}${path}`, {
				headers: { accept: 'image/jpeg,image/png' },
				signal: AbortSignal.timeout(15_000)
			});
		} catch {
			error(502, 'Could not download the backdrop');
		}
		if (!response.ok) error(502, 'Could not download the backdrop');

		const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
		if (!type || !BANNER_TYPES.has(type)) error(422, 'The backdrop is not a JPEG or PNG image');

		const bytes = await response.arrayBuffer();
		if (bytes.byteLength <= MAX_BANNER_SIZE) return new Blob([bytes], { type });
	}
	error(413, 'The backdrop is too large');
}

async function writeProfile(
	client: Client,
	did: Did,
	existing: StoredProfile,
	record: ProfileValue
) {
	const authenticated = contrail.authenticated(client);
	const input = {
		repo: did,
		collection: PROFILE_COLLECTION,
		rkey: PROFILE_RKEY,
		record: { ...record, $type: PROFILE_COLLECTION }
	};
	// createRecord fails if a profile appeared meanwhile; putRecord swaps on the read CID.
	const response = existing
		? await authenticated.post('com.atproto.repo.putRecord', {
				input: { ...input, swapRecord: existing.cid }
			})
		: await authenticated.post('com.atproto.repo.createRecord', { input });
	if (!response.ok) {
		error(response.status, responseMessage(response.data, 'Could not save your cover'));
	}
}

/** TMDB backdrops of a title to pick a cover from. */
export const loadCoverBackdrops = command(mediaSchema, async (media) => {
	requireSession();
	return loadBackdropPaths(media);
});

/** Uploads a TMDB backdrop and sets it as the banner of the popfeed profile, keeping every other field. */
export const setProfileCover = command(coverSchema, async ({ path, ...media }) => {
	const { client, did } = requireSession();
	if (!(await loadBackdropPaths(media)).includes(path)) {
		error(400, 'That backdrop is no longer available');
	}

	const [existing, image] = await Promise.all([loadProfile(client, did), downloadBackdrop(path)]);
	const upload = await client.post('com.atproto.repo.uploadBlob', { input: image });
	if (!upload.ok) {
		error(upload.status, responseMessage(upload.data, 'Could not upload the backdrop'));
	}

	// The new banner replaces the deprecated URL too.
	await writeProfile(client, did, existing, {
		...withoutBanner(existing?.value ?? {}),
		...(existing ? {} : { createdAt: new Date().toISOString() }),
		banner: upload.data.blob
	});
	return { ok: true };
});

/** Removes the popfeed banner so the Bluesky banner shows again. */
export const resetProfileCover = command(async () => {
	const { client, did } = requireSession();
	const existing = await loadProfile(client, did);
	if (!existing || !('banner' in existing.value || 'bannerUrl' in existing.value)) {
		return { ok: true };
	}

	await writeProfile(client, did, existing, withoutBanner(existing.value));
	return { ok: true };
});
