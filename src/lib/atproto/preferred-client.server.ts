import type { Client } from '@atcute/client';
import type { Did } from '@atcute/lexicons';
import { needsPermissions } from '@svelte-atproto/oauth/permissions';
import {
	PREFERRED_CLIENT_COLLECTION,
	PREFERRED_CLIENT_RKEY,
	parsePreferredSocialClient,
	preferredSocialClientRecord,
	type PreferredSocialClient
} from '@atmo-dev/kit/social';
import { atproto } from '$lib/atproto';

export const preferredClientRequirements = [
	{ type: 'repo', collection: PREFERRED_CLIENT_COLLECTION, action: 'create' },
	{ type: 'repo', collection: PREFERRED_CLIENT_COLLECTION, action: 'update' }
] as const;

/** Read straight from the viewer's PDS; the shared record is not indexed here. */
export async function getPreferredClientRecord(client: Client, did: Did, signal?: AbortSignal) {
	const response = await client.get('com.atproto.repo.getRecord', {
		params: { repo: did, collection: PREFERRED_CLIENT_COLLECTION, rkey: PREFERRED_CLIENT_RKEY },
		signal
	});
	if (!response.ok) {
		if (response.data.error === 'RecordNotFound') return null;
		throw new Error('Could not load preferred social app');
	}
	return { record: response.data.value as Record<string, unknown>, cid: response.data.cid };
}

/** `null` when there is no record or another app wrote one this app cannot use. */
export async function readPreferredClient(client: Client, did: Did, signal?: AbortSignal) {
	const current = await getPreferredClientRecord(client, did, signal);
	return parsePreferredSocialClient(current?.record);
}

/** Checks the current session's actual grant. Advisory: the PDS enforces it. */
export async function canSavePreferredClient() {
	try {
		for (const capability of preferredClientRequirements) {
			if (!(await atproto.api.can(capability))) return false;
		}
		return true;
	} catch {
		return false;
	}
}

export type SaveResult = 'saved' | 'conflict' | 'permission' | 'failed';

/**
 * Read, edit and conditionally write the shared record. Other apps' fields
 * survive; the swap fails instead of overwriting a concurrent change.
 */
export async function savePreferredClient(
	client: Client,
	did: Did,
	preference: PreferredSocialClient
): Promise<SaveResult> {
	const current = await getPreferredClientRecord(client, did, AbortSignal.timeout(5_000));
	const record: Record<string, unknown> = {
		...current?.record,
		...preferredSocialClientRecord(preference)
	};
	if (preference.client !== 'custom') delete record.customUrl;
	const response = await client.post('com.atproto.repo.putRecord', {
		input: {
			repo: did,
			collection: PREFERRED_CLIENT_COLLECTION,
			rkey: PREFERRED_CLIENT_RKEY,
			record,
			swapRecord: current?.cid ?? null
		},
		signal: AbortSignal.timeout(10_000)
	});
	if (response.ok) return 'saved';
	if (needsPermissions(response)) return 'permission';
	return response.data.error === 'InvalidSwap' ? 'conflict' : 'failed';
}
