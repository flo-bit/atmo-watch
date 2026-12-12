import { invalidateAll } from '$app/navigation';
import { oauthLogout } from '$lib/atproto/oauth.remote';
import { createListDialog } from '$lib/list.svelte';
import { posterSheet, posterStates } from '$lib/poster-state.svelte';
import { reviewDialog } from '$lib/review.svelte';
import { videoDialog } from '$lib/video.svelte';

let signingOut = false;

function closeViewerDialogs() {
	reviewDialog.hide();
	videoDialog.hide();
	createListDialog.hide();
	posterSheet.hide();
}

/** A tab can switch directly from one account to another without a logout here. */
export function setViewer(did: string | null) {
	if (posterStates.did !== did) {
		closeViewerDialogs();
		posterStates.setViewer(did);
	}
}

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
			closeViewerDialogs();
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
