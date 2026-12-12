import { error } from '@sveltejs/kit';
import type { Client } from '@atcute/client';
import { isCanonicalResourceUri, isCid } from '@atcute/lexicons/syntax';
import * as v from 'valibot';
import { getReviewRecordMetadata } from '$lib/tmdb.server';

const MAX_POSTER_SIZE = 2_000_000;
function isAllowedPosterUrl(value: string) {
	const url = new URL(value);
	return (
		url.protocol === 'https:' &&
		url.hostname === 'image.tmdb.org' &&
		url.pathname.startsWith('/t/p/')
	);
}
export const identitySchema = v.object({
	creativeWorkType: v.picklist(['movie', 'tv_show']),
	tmdbId: v.pipe(v.number(), v.integer(), v.minValue(1))
});
export const mediaSchema = v.object({
	...identitySchema.entries,
	title: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(1000)),
	posterUrl: v.optional(
		v.pipe(
			v.string(),
			v.url(),
			v.maxLength(2048),
			v.check(isAllowedPosterUrl, 'Poster must use the TMDB image service')
		)
	)
});
export const refSchema = v.object({
	uri: v.pipe(
		v.string(),
		v.maxLength(500),
		v.check((uri: string) => isCanonicalResourceUri(uri))
	),
	cid: v.pipe(
		v.string(),
		v.check((cid: string) => isCid(cid))
	)
});

export async function uploadPoster(client: Client, posterUrl: string, preparation?: AbortSignal) {
	let response: Response;
	const timeout = AbortSignal.timeout(15000);
	const signal = preparation ? AbortSignal.any([preparation, timeout]) : timeout;
	signal.throwIfAborted();
	try {
		response = await fetch(posterUrl, {
			headers: { accept: 'image/avif,image/webp,image/png,image/jpeg' },
			signal
		});
	} catch {
		error(502, 'Could not download the poster image');
	}
	if (!response.ok) error(502, 'Could not download the poster image');
	if (!isAllowedPosterUrl(response.url)) error(502, 'The poster image redirected unexpectedly');
	const contentType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
	if (!contentType?.startsWith('image/')) error(422, 'The poster URL did not return an image');
	if (Number(response.headers.get('content-length')) > MAX_POSTER_SIZE)
		error(413, 'The poster image is too large');
	const bytes = await response.arrayBuffer();
	if (bytes.byteLength > MAX_POSTER_SIZE) error(413, 'The poster image is too large');
	signal.throwIfAborted();
	const upload = await client.post('com.atproto.repo.uploadBlob', {
		input: new Blob([bytes], { type: contentType }),
		signal
	});
	if (!upload.ok) error(upload.status, upload.data.message ?? 'Could not upload the poster image');
	return upload.data.blob;
}
export async function loadMetadata(media: v.InferOutput<typeof identitySchema>) {
	try {
		return await getReviewRecordMetadata(media.tmdbId, media.creativeWorkType);
	} catch {
		error(502, 'Could not load the media details needed to save this entry');
	}
}
