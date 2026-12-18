import { PREFERRED_CLIENT_SCOPE } from '@atmo-dev/kit/social';
import { likeScope, readScopes, replyScope } from '$lib/bluesky';

export const watchScopes = [
	'repo:social.popfeed.feed.review',
	'repo:social.popfeed.feed.comment',
	'repo:social.popfeed.feed.like',
	'repo:social.popfeed.feed.list',
	'repo:social.popfeed.feed.listItem',
	'repo:watch.atmo.alpha.video',
	'repo:social.popfeed.actor.profile',
	'blob:*/*'
];
export const socialScopes = [...readScopes.split(' '), PREFERRED_CLIENT_SCOPE];
export const interactionScopes = [replyScope, likeScope];

// The browser sends one choice, never the scope string used for authorization.
export function loginScope(interact: boolean) {
	return ['atproto', ...watchScopes, ...socialScopes, ...(interact ? interactionScopes : [])].join(
		' '
	);
}
