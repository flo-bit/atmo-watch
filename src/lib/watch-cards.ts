import { watchLinks } from '@atmo-dev/kit/watch-data';
import type { ReviewLikes } from '@atmo-dev/kit/watch';
import { likeReview, unlikeReview } from '$lib/review-interactions.remote';

/** atmo.watch's own pages as paths, for Kit's cards: they open in the same tab. */
export const links = watchLinks('');

/** Liking on Kit's review cards. */
export const likes: ReviewLikes = {
	like: (review) => likeReview({ reviewUri: review.uri }),
	unlike: async (review, likeUri) => {
		await unlikeReview({ reviewUri: review.uri, likeUri });
	}
};
