import type { SupportedCreativeWorkType } from '@atmo-dev/kit/watch-data';
import type { Did } from '@atcute/lexicons';
import { getCommunityPresence, hasCommunityContent } from '$lib/community-presence.server';
import { getMediaRatingSummary, getMediaReviewsPage } from '$lib/reviews.server';
import { getMediaSubmittedVideos } from '$lib/videos.server';

/**
 * A title's reviews, ratings and submitted videos. Everyone reads them through
 * the shared caches; the viewer's likes are added per request. `fresh` (the
 * viewer just wrote something) reads past the caches, so they see it at once.
 */
export async function getMediaCommunity({
	tmdbId,
	creativeWorkType,
	viewerDid,
	fresh = false
}: {
	tmdbId: number;
	creativeWorkType: SupportedCreativeWorkType;
	viewerDid?: Did | null;
	fresh?: boolean;
}) {
	const presence = fresh ? null : await getCommunityPresence(tmdbId, creativeWorkType);
	let failed = false;
	const [reviewPage, ratingSummary, submittedVideos] = await Promise.all([
		presence?.hasReviews === false
			? { reviews: [], cursor: null }
			: getMediaReviewsPage({ tmdbId, creativeWorkType, limit: 12, viewerDid, fresh }).catch(
					(cause) => {
						failed = true;
						console.error('Could not load reviews from Contrail', cause);
						return { reviews: [], cursor: null };
					}
				),
		presence?.hasReviews === false
			? { score: null, count: 0, histogram: null }
			: getMediaRatingSummary(tmdbId, creativeWorkType, fresh).catch((cause) => {
					failed = true;
					console.error('Could not load rating summary from Contrail', cause);
					return { score: null, count: 0, histogram: null };
				}),
		getMediaSubmittedVideos(tmdbId, creativeWorkType, presence, fresh).catch((cause) => {
			failed = true;
			console.error('Could not load submitted videos from Contrail', cause);
			return [];
		})
	]);

	const observedContent =
		reviewPage.reviews.length > 0 || ratingSummary.count > 0 || submittedVideos.length > 0;
	return {
		reviews: reviewPage.reviews,
		reviewCursor: reviewPage.cursor,
		ratingSummary,
		submittedVideos,
		// Only a successful presence check (or complete uncached reads) may
		// prove absence. Transient failures must not de-index an existing title.
		hasCommunityContent: observedContent
			? true
			: presence
				? hasCommunityContent(presence)
				: fresh && !failed
					? false
					: null
	};
}
