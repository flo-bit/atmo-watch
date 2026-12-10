import { invalidateAll } from '$app/navigation';
import { oauthLogout } from '$lib/atproto/oauth.remote';
import { createListDialog } from '$lib/list.svelte';
import { posterSheet } from '$lib/poster-state.svelte';
import { reviewDialog } from '$lib/review.svelte';
import { videoDialog } from '$lib/video.svelte';

let signingOut = false;

/**
 * Ends the session, closes the dialogs that need one and loads the page again
 * signed out, without leaving it. If ending the session fails, the dialogs stay
 * and the reload shows that the viewer is still signed in. Never rejects.
 */
export async function signOut() {
	if (signingOut) return;
	signingOut = true;
	try {
		try {
			await oauthLogout();
			reviewDialog.hide();
			videoDialog.hide();
			createListDialog.hide();
			posterSheet.hide();
		} catch (cause) {
			console.error('Could not sign out', cause);
		}
		await invalidateAll();
	} catch (cause) {
		console.error('Could not reload the page after signing out', cause);
	} finally {
		signingOut = false;
	}
}
