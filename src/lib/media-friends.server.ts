import type { Client } from '@atcute/client';
import type { Did } from '@atcute/lexicons';
import { contrail } from '$lib/contrail-client.server';
import { getFollowedDids } from '$lib/home-signed-in.server';
import { getReviewAuthor, toReview } from '$lib/reviews.server';
import type { ActorSummary, ReviewCardModel, SupportedCreativeWorkType } from '$lib/types';

const FRIEND_REVIEW_LIMIT = 20;

export type MediaFriend = {
	author: ActorSummary;
	watchedAt?: string;
	/** 1–10; absent when they only marked it watched or wrote a review without stars. */
	rating?: number;
	reviewUri?: string;
};

export type MediaFriends = {
	friends: MediaFriend[];
	/** Average of the friends' ratings; null when none of them rated it. */
	score: number | null;
	ratingCount: number;
	reviews: ReviewCardModel[];
};

const EMPTY: MediaFriends = { friends: [], score: null, ratingCount: 0, reviews: [] };

type Media = { tmdbId: number; creativeWorkType: SupportedCreativeWorkType };

async function getMediaFriendLogs(actors: Did[], media: Media) {
	const response = await contrail.get('watch.atmo.review.listMediaFriends', {
		params: { actors, tmdbId: media.tmdbId, creativeWorkType: media.creativeWorkType }
	});
	if (!response.ok) throw new Error(`Could not load friends' logs (${response.status})`);

	return response.data.items.map((item): MediaFriend => ({
		author: getReviewAuthor(item.did, response.data.profiles),
		...(item.watchedAt ? { watchedAt: item.watchedAt } : {}),
		...(item.rating ? { rating: item.rating } : {}),
		...(item.reviewUri ? { reviewUri: item.reviewUri } : {})
	}));
}

async function getMediaFriendReviews(actors: Did[], media: Media, viewer: Did) {
	const response = await contrail.get('watch.atmo.review.listWrittenByActors', {
		params: {
			actors,
			creativeWorkType: media.creativeWorkType,
			identifiersTmdbId: String(media.tmdbId),
			limit: FRIEND_REVIEW_LIMIT,
			order: 'desc',
			profiles: true,
			hydrateLikes: 50
		}
	});
	if (!response.ok) throw new Error(`Could not load friends' reviews (${response.status})`);

	const profiles = response.data.profiles ?? [];
	return response.data.records.flatMap((record): ReviewCardModel[] => {
		const author = getReviewAuthor(record.did, profiles);
		const review = toReview(record, author.handle);
		if (
			!review?.text.trim() ||
			review.media.tmdbId !== media.tmdbId ||
			review.media.creativeWorkType !== media.creativeWorkType
		) {
			return [];
		}
		return [
			{
				...review,
				author,
				viewerLikeUri: record.likes?.find((like) => like.did === viewer)?.uri ?? null
			}
		];
	});
}

export function summarizeFriends(friends: MediaFriend[]) {
	const ratings = friends.flatMap((friend) => (friend.rating ? [friend.rating] : []));
	return {
		score: ratings.length
			? ratings.reduce((total, rating) => total + rating, 0) / ratings.length
			: null,
		ratingCount: ratings.length
	};
}

/**
 * Who of the accounts the viewer follows logged this title, and their written
 * reviews. Personal to the viewer: never cached publicly. Failures leave the
 * section out rather than breaking the page.
 */
export async function loadMediaFriends(
	viewer: Did,
	client: Client | null,
	media: Media
): Promise<MediaFriends> {
	if (!client) return EMPTY;
	try {
		const follows = await getFollowedDids(client, viewer);
		if (!follows.length) return EMPTY;
		const [friends, reviews] = await Promise.all([
			getMediaFriendLogs(follows, media),
			getMediaFriendReviews(follows, media, viewer)
		]);
		return { friends, reviews, ...summarizeFriends(friends) };
	} catch (cause) {
		console.error('Could not load friends for a title', cause);
		return EMPTY;
	}
}
