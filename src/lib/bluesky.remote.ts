import { dev } from '$app/environment';
import { command, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import * as v from 'valibot';
import { isCanonicalResourceUri, isDid } from '@atcute/lexicons/syntax';
import { graphemeLength } from '@atmo-dev/kit';
import { publisher } from './server/mentions';
import { feed, conversation } from './server/bluesky';

const viewer = v.nullable(v.string());
const uri = v.pipe(
	v.string(),
	v.maxLength(600),
	v.check((value: string) => isCanonicalResourceUri(value))
);
function context(viewer: string | null) {
	const { platform, locals } = getRequestEvent();
	const did = publisher();
	const db = platform?.env.DB;
	if (!did || !db) error(404);
	if (locals.did !== viewer) error(401);
	return { db, did, locals };
}
export const loadPosts = command(
	v.object({
		viewer,
		movieId: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
		actor: v.optional(
			v.pipe(
				v.string(),
				v.check((value: string) => isDid(value))
			)
		),
		sort: v.picklist(['friends', 'popular', 'following', 'critics', 'newest']),
		cursor: v.optional(v.pipe(v.string(), v.maxLength(800)))
	}),
	async (input) => {
		const ctx = context(input.viewer);
		if (!input.movieId && !input.actor) {
			if (input.sort === 'friends') error(400);
			// No scheduled events on a local SvelteKit server. Warm in the
			// background, independently of the visitor's account and permissions.
			if (dev && !input.viewer && input.sort === 'popular' && !input.cursor) {
				const event = getRequestEvent();
				if (['127.0.0.1', 'localhost', '[::1]'].includes(event.url.hostname)) {
					event.platform?.context?.waitUntil(
						import('./server/sky-ranking')
							.then(({ refreshPopular }) => refreshPopular(ctx.db))
							.catch(() => console.warn('Local popular review refresh failed.'))
					);
				}
			}
		}
		return feed(ctx, input);
	}
);
export const loadThread = command(v.object({ viewer, uri }), ({ viewer, uri }) =>
	conversation(context(viewer), uri)
);
export const interact = command(
	v.object({
		viewer: v.string(),
		uri,
		cid: v.string(),
		action: v.picklist(['like', 'reply']),
		text: v.optional(v.pipe(v.string(), v.maxLength(3000)))
	}),
	async (input) => {
		const ctx = context(input.viewer);
		const { client, did } = ctx.locals;
		if (!client || !did) error(401);
		const current = await conversation(ctx, input.uri);
		if (!current || current === 'permission' || current.cid !== input.cid) error(409);
		const like = input.action === 'like';
		if (like ? !current.canLike || current.liked : !current.canReply || current.replyDisabled)
			error(403);
		const text = input.text?.trim() ?? '';
		if (
			!like &&
			(!text || graphemeLength(text) > 300 || new TextEncoder().encode(text).length > 3000)
		)
			error(400);
		const subject = { uri: input.uri, cid: current.cid };
		const collection = like ? 'app.bsky.feed.like' : 'app.bsky.feed.post';
		const record = {
			$type: collection,
			createdAt: new Date().toISOString(),
			...(like ? { subject } : { text, reply: { root: subject, parent: subject } })
		};
		const result = await client.post('com.atproto.repo.createRecord', {
			input: { repo: did, collection, record, validate: true }
		});
		if (!result.ok) error(502, 'Could not publish on Bluesky.');
		return result.data.uri;
	}
);
