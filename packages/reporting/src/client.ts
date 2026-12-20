import type { Details, Intake, Subject, Submission } from './index';
import type { Result } from './server';

export type Context = { viewer: string; subject: Subject; target: Intake };
const key = 'atmo:report-return';

// Only a single-use salted digest and time live in this tab. The URL carries a nonce, no draft.
async function fingerprint(nonce: string, { viewer, subject, target }: Context) {
	const data = JSON.stringify([
		nonce,
		location.pathname,
		viewer,
		subject.uri,
		subject.cid,
		target.version
	]);
	return Array.from(
		new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data)))
	).join('.');
}

/** A redirect leaves this promise pending. A resolved request is NOT evidence of a grant. */
export async function requestAccess(
	context: Context,
	request: (scope: string, options: { returnTo: string }) => Promise<void>
) {
	const nonce = crypto.randomUUID();
	const returnTo = `${location.pathname}#report-${nonce}`;
	const saved = JSON.stringify({ hash: await fingerprint(nonce, context), at: Date.now() });
	sessionStorage.setItem(key, saved);
	try {
		await request(context.target.scope, { returnTo });
	} finally {
		if (sessionStorage.getItem(key) === saved) sessionStorage.removeItem(key);
	}
}

/** Multiple triggers can mount together. Only the matching revision may consume the return. */
export async function resume(context: Context) {
	const nonce = /^#report-([a-f0-9-]{36})$/.exec(location.hash)?.[1];
	if (!nonce) return false;
	try {
		const saved = sessionStorage.getItem(key);
		if (!saved) return false;
		const { at, hash } = JSON.parse(saved);
		if (hash !== (await fingerprint(nonce, context)) || sessionStorage.getItem(key) !== saved)
			return false;
		sessionStorage.removeItem(key);
		return (
			at <= Date.now() &&
			Date.now() - at < 600_000 &&
			!new URL(location.href).searchParams.has('error')
		);
	} catch {
		return false;
	}
}

const unconfirmed = {
	message:
		'Your report may already have been submitted. Check with the moderators before sending again.'
};

/** Make one guard per browser session, not a server singleton. No private draft is kept here. */
export function submissions(send: (input: Submission) => Promise<Result>) {
	const attempts = new Map<string, 'pending' | 'submitted'>();
	return async (context: Context, details: Details) => {
		const {
			viewer,
			target: { version },
			subject: { uri, cid }
		} = context;
		const id = JSON.stringify([viewer, version, uri, cid]);
		if (attempts.get(id) === 'submitted')
			return { message: 'You already reported this version. No new report was sent.' };
		if (attempts.has(id)) return unconfirmed;
		attempts.set(id, 'pending');
		let result: Result;
		try {
			result = await send({ ...details, viewer, version, subject: { uri, cid } });
		} catch {
			return unconfirmed;
		}
		if (result === 'uncertain') return unconfirmed;
		if (result === 'submitted') {
			attempts.set(id, 'submitted');
			return;
		}
		attempts.delete(id);
		switch (result) {
			case 'permission':
			case 'revoked':
			case 'session':
				return { message: 'Sign in again to report, or report by email.', needsSignIn: true };
			case 'limited':
				return { message: 'Too many reports. Try again later.' };
			case 'unsupported':
				return { message: 'Your provider does not support private reports.' };
			case 'changed':
				return { message: 'Reporting has changed. Reload this page.' };
			case 'stale':
				return { message: 'This content has changed or is no longer available. Reload this page.' };
			case 'invalid':
				return { message: 'Check the report details.' };
			case 'unavailable':
				return { message: 'Reporting is unavailable right now.' };
			default:
				attempts.set(id, 'pending');
				return unconfirmed;
		}
	};
}
