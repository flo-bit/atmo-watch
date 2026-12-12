import type { ActorIdentifier, Did } from '@atcute/lexicons';
import { accountHandle } from '@atmo-dev/kit/watch-data';
import { getAtprotoCdnImageUrl } from '$lib/atproto/images';
import { cachePublicData, getPublicDataCache } from '$lib/cache.server';
import { contrail, resolveAccount } from '$lib/contrail-client.server';

/** Profiles are public and change rarely; a new avatar or name can take a minute. */
const PROFILE_TTL = 60;

export type ActorProfile = {
	did: Did;
	handle: string;
	displayName?: string;
	avatarUrl?: string;
	bannerUrl?: string;
	/** The banner comes from the popfeed profile rather than Bluesky. */
	customBanner?: boolean;
};

/** Resolves a handle or DID to its public profile; `null` when there is no such account. */
export async function getActorProfile(actor: ActorIdentifier): Promise<ActorProfile | null> {
	const response = await contrail.get('watch.atmo.getProfile', { params: { actor } });
	if (!response.ok) {
		if (response.status === 400) return null;
		// 404: no profile record (or a hidden account). Accounts without a Bluesky
		// profile still get a page with their handle and the default avatar.
		if (response.status === 404) return accountWithoutProfile(actor);
		throw new Error(`Could not load profile from Contrail (${response.status})`);
	}

	const bskyProfile = response.data.profiles.find(
		(entry) => entry.collection === 'app.bsky.actor.profile'
	);
	const popfeedProfile = response.data.profiles.find(
		(entry) => entry.collection === 'social.popfeed.actor.profile'
	);
	const profileEntry = bskyProfile ?? popfeedProfile;
	if (!profileEntry) return accountWithoutProfile(actor);

	const did = profileEntry.did;
	const avatar =
		bskyProfile?.value && 'avatar' in bskyProfile.value ? bskyProfile.value.avatar : undefined;
	const popfeedBanner = popfeedProfile?.value?.banner;
	const legacyPopfeedBannerUrl =
		popfeedProfile?.value && 'bannerUrl' in popfeedProfile.value
			? popfeedProfile.value.bannerUrl
			: undefined;
	const bskyBanner = bskyProfile?.value?.banner;
	const customBannerUrl =
		(popfeedBanner
			? getAtprotoCdnImageUrl({ did, blob: popfeedBanner, preset: 'banner' })
			: undefined) ?? legacyPopfeedBannerUrl;
	const bannerUrl =
		customBannerUrl ??
		(bskyBanner ? getAtprotoCdnImageUrl({ did, blob: bskyBanner, preset: 'banner' }) : undefined);

	return {
		did,
		handle: accountHandle(profileEntry.handle, did),
		displayName: popfeedProfile?.value?.displayName ?? bskyProfile?.value?.displayName,
		avatarUrl: avatar ? getAtprotoCdnImageUrl({ did, blob: avatar, preset: 'avatar' }) : undefined,
		bannerUrl,
		...(customBannerUrl ? { customBanner: true } : {})
	};
}

/**
 * `getActorProfile` through the shared one-minute cache. Contrail's getProfile
 * takes several sequential statements, and every profile page needs it first.
 * `fresh` (the viewer just wrote something, such as a new cover) skips the cache.
 */
export function getCachedActorProfile(actor: ActorIdentifier, fresh = false, locals?: App.Locals) {
	if (!locals || actor !== locals.did) return readProfile(actor, fresh);
	// The layout avatar and home greeting can miss concurrently. Never share
	// a Worker's in-flight I/O across requests, or across freshness modes.
	const pending = viewerReads.get(locals);
	if (pending?.actor === actor && pending.fresh === fresh) return pending.work;
	const work = readProfile(actor, fresh);
	viewerReads.set(locals, { actor, fresh, work });
	return work;
}

const viewerReads = new WeakMap<
	App.Locals,
	{
		actor: ActorIdentifier;
		fresh: boolean;
		work: Promise<ActorProfile | null>;
	}
>();

function readProfile(actor: ActorIdentifier, fresh: boolean) {
	if (fresh) return getActorProfile(actor);
	const key = actor.startsWith('did:') ? actor : actor.toLowerCase();
	return cachePublicData(
		getPublicDataCache(PROFILE_TTL),
		`contrail:profile:v1:${key}`,
		() => getActorProfile(actor),
		// Unknown accounts stay out: probes for random names must not push real
		// entries out of the shared memory cache (`resolveAccount` remembers misses).
		(profile) => profile !== null
	);
}

async function accountWithoutProfile(actor: ActorIdentifier): Promise<ActorProfile | null> {
	const account = await resolveAccount(actor);
	return account && { did: account.did, handle: account.handle };
}
