import type { ActorIdentifier, Did } from '@atcute/lexicons';
import { accountHandle } from '$lib/handles';
import { getAtprotoCdnImageUrl } from '$lib/atproto/images';
import { contrail, resolveAccount } from '$lib/contrail-client.server';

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

async function accountWithoutProfile(actor: ActorIdentifier): Promise<ActorProfile | null> {
	const account = await resolveAccount(actor);
	return account && { did: account.did, handle: account.handle };
}
