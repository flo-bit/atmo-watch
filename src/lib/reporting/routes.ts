import { publicRecord, recordSubject } from '@atmo-dev/reporting';
import { socialPostUrl } from '@atmo-dev/kit/social';

export function nativeKind(collection: string) {
	switch (collection) {
		case 'social.popfeed.feed.review':
			return 'review';
		case 'social.popfeed.feed.comment':
			return 'comment';
		case 'social.popfeed.feed.list':
			return 'list';
	}
}

export type Content = { uri: string; cid?: string };

/** Never select the destination by displaying client, link, author handle or preferred app. */
export function route(content: Content, viewer?: string | null) {
	const ref = publicRecord(content.uri);
	if (!ref || ref.did === viewer) return;
	const actor = encodeURIComponent(ref.did);
	const key = encodeURIComponent(ref.rkey);
	if (ref.collection === 'app.bsky.feed.post') {
		const url = socialPostUrl(content.uri);
		return url ? { kind: 'post' as const, url } : undefined;
	}
	const kind = nativeKind(ref.collection);
	if (!kind || !content.cid) return;
	const subject = { uri: content.uri, cid: content.cid };
	if (!recordSubject(subject)) return;
	// Comments have no standalone Watch page. Use the exact public AT URI, not the parent review.
	const url =
		kind === 'comment' ? content.uri : `https://atmo.watch/profile/${actor}/${kind}/${key}`;
	return { kind, url, subject };
}
