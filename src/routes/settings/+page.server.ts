import { fail } from '@sveltejs/kit';
import { parsePreferredSocialClient } from '@atmo-dev/kit/social';
import {
	canSavePreferredClient,
	readPreferredClient,
	savePreferredClient
} from '$lib/atproto/preferred-client.server';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, setHeaders }) => {
	setHeaders({ 'cache-control': 'private, no-store' });
	const { did, client } = locals;
	if (!did || !client) {
		return { canSave: false, preferredClient: null, loadFailed: false };
	}
	// Always fresh here, so a change made in another app shows up, and a failed
	// read never presents the default as the saved selection.
	const [canSave, preference] = await Promise.all([
		canSavePreferredClient(),
		readPreferredClient(client, did, AbortSignal.timeout(5_000)).then(
			(preferredClient) => ({ preferredClient, loadFailed: false }),
			() => ({ preferredClient: null, loadFailed: true })
		)
	]);
	return { canSave, ...preference };
};

export const actions: Actions = {
	default: async ({ request, locals }) => {
		const { did, client } = locals;
		if (!did || !client) return fail(401, { message: 'Sign in to save your selection.' });
		const form = await request.formData();
		// The form was rendered for one account; never save it to another.
		if (form.get('viewer') !== did) {
			return fail(409, { message: 'You switched accounts. Check your selection and try again.' });
		}
		const preference = parsePreferredSocialClient({
			client: form.get('client'),
			customUrl: form.get('customUrl')
		});
		if (!preference) {
			return fail(400, { message: 'Enter a valid web address without a query or fragment.' });
		}
		if (!(await canSavePreferredClient())) return fail(403, { permission: true });
		try {
			const result = await savePreferredClient(client, did, preference);
			if (result === 'saved') return { saved: true, did, preferredClient: preference };
			if (result === 'permission') return fail(403, { permission: true });
			return fail(result === 'conflict' ? 409 : 502, {
				message:
					result === 'conflict'
						? 'Your selection changed elsewhere. Reload and try again.'
						: 'Could not save your selection. Try again.'
			});
		} catch {
			return fail(502, { message: 'Could not reach your data server. Try again.' });
		}
	}
};
