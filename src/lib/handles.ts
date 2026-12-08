const INVALID_HANDLE = 'handle.invalid';

/**
 * The handle to use for an account, or its DID when the handle is missing or does
 * not verify (`handle.invalid`). The result always works as a profile route param.
 */
export function accountHandle(handle: string | null | undefined, did: string): string {
	const clean = handle?.replace(/^@/, '').trim();
	return clean && clean.toLowerCase() !== INVALID_HANDLE ? clean : did;
}

/** `@alice.test`, or a shortened DID for an account without a working handle. */
export function handleLabel(handle: string): string {
	const clean = handle.replace(/^@/, '');
	if (!clean.startsWith('did:')) return `@${clean}`;
	// did:plc identifiers are random; a did:web is a readable domain.
	if (!clean.startsWith('did:plc:')) return clean;
	return clean.length > 18 ? `${clean.slice(0, 16)}…` : clean;
}
