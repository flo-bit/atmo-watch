import { getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';

// The session is authoritative. The displayed DID is only a precondition: another
// tab may have changed accounts before this tab noticed, even between two writes.
export function requireViewer(expectedDid?: string) {
	const { client, did } = getRequestEvent().locals;
	if (!client || !did) error(401, 'Sign in again to continue.');
	if (expectedDid !== undefined && expectedDid !== did)
		error(409, 'Your account changed. Reload before editing.');
	return { client, did };
}
