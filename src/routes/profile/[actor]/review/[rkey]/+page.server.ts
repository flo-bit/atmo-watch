import { error } from '@sveltejs/kit';
import type { ResourceUri } from '@atcute/lexicons';
import { isRecordKey } from '@atcute/lexicons/syntax';
import { contrail } from '$lib/contrail-client.server';
import { reviewFromRecord } from '@atmo-dev/kit/watch-data';
import { getReviewInteractions } from '$lib/reviews.server';
import { getMediaHeader } from '$lib/tmdb.server';
import { loadProfileRoute } from '$lib/profile-route.server';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	if (!isRecordKey(params.rkey)) error(404, 'Review not found');

	const profile = await loadProfileRoute(params.actor);
	const reviewUri = `at://${profile.did}/social.popfeed.feed.review/${params.rkey}` as ResourceUri;
	const reviewResponse = await contrail.get('watch.atmo.review.getRecord', {
		params: { uri: reviewUri, profiles: true }
	});

	if (!reviewResponse.ok) {
		if (reviewResponse.status === 400 || reviewResponse.status === 404) {
			error(404, 'Review not found');
		}
		error(502, 'Could not load review');
	}

	const review = reviewFromRecord(reviewResponse.data, { handle: profile.handle });
	if (!review) error(404, 'Review not found');

	const [interactions, mediaHeader] = await Promise.all([
		getReviewInteractions(reviewUri, locals.did, reviewResponse.data.likesCount ?? 0).catch(
			(cause) => {
				console.error('Could not load review interactions from Contrail', cause);
				return {
					likeCount: reviewResponse.data.likesCount ?? 0,
					commentCount: reviewResponse.data.commentsCount ?? 0,
					viewerLikeUri: null,
					comments: []
				};
			}
		),
		getMediaHeader(review.media.tmdbId, review.media.creativeWorkType).catch((cause) => {
			console.error('Could not load media header from TMDB', cause);
			return null;
		})
	]);

	// The record may not name the title; TMDB does.
	if (!review.media.title && mediaHeader) review.media.title = mediaHeader.item.title;

	return {
		review: {
			...review,
			cid: reviewResponse.data.cid,
			author: {
				...review.author,
				displayName: profile.displayName,
				avatarUrl: profile.avatarUrl
			}
		},
		mediaHeader,
		...interactions
	};
};
