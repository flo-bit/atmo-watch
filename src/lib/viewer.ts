import { invalidateAll } from '$app/navigation';
import { page } from '$app/state';
import { currentViewer } from '$lib/atproto/oauth.remote';
import { errorMessage } from '$lib/utils';

let checking = false;

/** A background tab can outlive its login. A failed request alone isn't proof of logout. */
export async function checkViewer() {
	const shown = page.data.did;
	if (checking) return;
	checking = true;
	try {
		const did = await currentViewer();
		if (shown === page.data.did && did !== shown) await invalidateAll();
	} catch {
		// Offline or transient error: keep the current page and check again next time.
	} finally {
		checking = false;
	}
}

export function viewerError(cause: unknown, fallback: string) {
	checkUnauthorized(cause);
	return errorMessage(cause, fallback);
}

export function checkUnauthorized(cause: unknown) {
	if (cause && typeof cause === 'object' && 'status' in cause && cause.status === 401) {
		void checkViewer();
	}
}
