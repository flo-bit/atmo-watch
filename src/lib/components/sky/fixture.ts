import type { SkyReview, Conversation } from '$lib/bluesky';
export function fixture(i = 1): SkyReview {
	const createdAt = `2026-03-${String(i).padStart(2, '0')}T03:02:21Z`;
	const uri = `at://did:plc:user${i}/app.bsky.feed.post/row${i}`;
	return {
		uri,
		createdAt,
		critic: i === 1,
		media: {
			creativeWorkType: 'movie',
			tmdbId: 603,
			title: 'The Matrix',
			year: '1999',
			poster: null
		},
		post: {
			uri,
			href: `https://bsky.app/profile/did:plc:user${i}/post/row${i}`,
			createdAt,
			author: {
				did: `did:plc:user${i}`,
				name: ['Sam Rivera', 'Jean Chen', 'Harper West', 'Lou Ahmed'][i - 1] ?? 'Lee Park',
				handle: `review${i}.example`
			},
			text:
				[
					'I had forgotten how quiet the first half hour is. Every cut gives you just enough time to wonder what you saw.',
					'The lobby scene hits differently on a big screen. Finally got to see it on film.',
					'Still thinking about the sound design in the subway scene.',
					'Twenty years on, the costumes might be the best part.'
				][i - 1] ?? 'A great double feature with Dark City.',
			likeCount: 32 - i,
			replyCount: 1
		}
	};
}
export function sampleThread(i = 1): Conversation {
	const review = fixture(i);
	review.post.replies = [
		{
			...fixture(5).post,
			text: 'The phone ringing in the empty office is such a great detail.',
			replyCount: 0
		}
	];
	return { review, cid: 'mock', liked: false, replyDisabled: false, canLike: true, canReply: true };
}
