import type { PostData } from '@atmo-dev/kit';
import type { MediaSummary, ReviewCardModel } from '@atmo-dev/kit/watch-data';

export const appview = 'did:web:api.bsky.app#bsky_appview';
export const readScopes = ['getPosts', 'getPostThread']
	.map((method) => `rpc:app.bsky.feed.${method}?aud=${encodeURIComponent(appview)}`)
	.join(' ');
export const likeScope = 'repo:app.bsky.feed.like?action=create';
export const replyScope = 'repo:app.bsky.feed.post?action=create';
export type SkyReview = {
	uri: string;
	createdAt: string;
	media: MediaSummary;
	post: PostData;
	/** Omitted when the original post has not been checked. */
	containsSpoilers?: boolean;
	critic: boolean;
};
export type SkyPage = {
	reviews: SkyReview[];
	cursor: string | null;
	critics: boolean;
	sentiment?: { positive: number; mixed: number; negative: number };
	permission?: boolean;
};
export type Conversation = {
	review: SkyReview;
	cid: string;
	liked: boolean;
	replyDisabled: boolean;
	canLike: boolean;
	canReply: boolean;
};
// Source warnings are independent of the discovery flag. Only the original
// is scored; a warning in a quoted post or preview also covers its container.
function warns(text = '') {
	const source = text
		.normalize('NFKC')
		.toLowerCase()
		.replace(/\ufe0f/g, '')
		.replace(
			/\b(?:no|without|non)[\s-]*(?:(?:any|major|big|plot)\s+)?spoilers?\b|\bspoilers?[\s‐‑–-]*free\b/g,
			''
		);
	return /(?:^|[#[(⚠]|\b(?:cw|warning|contains?|includes?|major|minor|possible|potential|big|plot)\b)[\s:!⚠*-]*spoilers?\b|\bspoilers?[\s-]*(?:alert|warning|ahead|below|for|discussion|review)\b|\bspoilers?\s*[:!]/m.test(
		source
	);
}
export function spoilerWarning(post: PostData): boolean {
	return (
		warns(post.text) ||
		!!post.embeds?.some((embed) => {
			switch (embed.type) {
				case 'quote':
					return !!embed.post && spoilerWarning(embed.post);
				case 'images':
					return embed.images.some((image) => warns(image.alt));
				case 'video':
					return warns(embed.alt);
				case 'external':
				case 'record':
					return warns(embed.title) || warns(embed.description);
				default:
					return false;
			}
		})
	);
}
export function mix(native: ReviewCardModel[], sky: SkyReview[]) {
	return [...native, ...sky].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}
export function popularAmongFriends(reviews: (SkyReview | ReviewCardModel)[]) {
	const films = new Map<number, { media: MediaSummary; people: Set<string> }>();
	for (const row of reviews) {
		if (row.media.creativeWorkType !== 'movie') continue;
		const film = films.get(row.media.tmdbId) ?? { media: row.media, people: new Set<string>() };
		film.people.add('post' in row ? row.post.author.did : row.author.did);
		films.set(row.media.tmdbId, film);
	}
	return [...films.values()]
		.filter((f) => f.people.size > 1)
		.sort((a, b) => b.people.size - a.people.size)
		.slice(0, 6);
}
