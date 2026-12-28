import { encode } from '@atcute/cbor';
import { CODEC_DCBOR, create, toString } from '@atcute/cid';
import { isDid } from '@atcute/lexicons/syntax';
import {
	REPORT,
	reasons,
	recordSubject,
	type Intake,
	type Subject,
	type Submission
} from './index';

export type Session = {
	did: string;
	session: { did: string };
	client: { handler(path: string, init: RequestInit): Promise<Response> };
	permissions: () => Promise<{ did: string | null; grantedScope: readonly string[] }>;
};

export type Confirm = (
	subject: Subject,
	record: NonNullable<ReturnType<typeof recordSubject>>
) => Promise<boolean>;

/** No input, receipt or exception is returned. Confirm against a public source, not a supplied URL. */
export async function submit(target: Intake, viewer: Session, input: Submission, confirm: Confirm) {
	const { did, session, client } = viewer;
	if (!isDid(did) || !client || session?.did !== did || input?.viewer !== did) return 'session';
	if (input.version !== target.version) return 'changed';
	const { subject, reasonType, reason } = input;
	const ref = subject && recordSubject(subject);
	if (!ref || ref.did === did || !reasons.includes(reasonType)) return 'invalid';
	if (reason !== undefined && (typeof reason !== 'string' || reason.length > 2000))
		return 'invalid';
	const record = {
		$type: REPORT,
		subject: subject.uri,
		subjectCid: subject.cid,
		reasonType,
		...(reason?.trim() ? { reason: reason.trim() } : {}),
		createdAt: new Date().toISOString()
	};
	const rkey = crypto.randomUUID();
	const body = JSON.stringify({ space: target.space, repo: did, collection: REPORT, record, rkey });
	if (new TextEncoder().encode(body).length > 16384) return 'invalid';
	try {
		const snapshot = await viewer.permissions();
		if (snapshot.did !== did) return 'session';
		if (!target.granted(snapshot.grantedScope)) return 'permission';
		if (!(await confirm({ uri: record.subject, cid: record.subjectCid }, ref))) return 'stale';
	} catch {
		return 'unavailable';
	}

	// Single dispatch to the reporter's authenticated PDS. Never follow a redirect or notify
	// a public index. An exact private receipt confirms submission, not host indexing.
	try {
		const response = await client.handler('/xrpc/com.atproto.space.createRecord', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body,
			redirect: 'manual',
			signal: AbortSignal.timeout(8000)
		});
		if (response.redirected || response.type === 'opaqueredirect') return 'uncertain';
		if (response.status === 401 || response.status === 403) return 'revoked';
		if (response.status === 429) return 'limited';
		if (response.status === 501) return 'unsupported';
		if (response.status === 400) {
			const { error } = (await response.json()) as { error?: string };
			switch (error) {
				case 'ExpiredToken':
				case 'InvalidToken':
				case 'InsufficientScope':
				case 'ScopeMissing':
				case 'ScopeMissingError':
					return 'revoked';
				case 'RateLimitExceeded':
					return 'limited';
				case 'MethodNotImplemented':
				case 'XRPCNotSupported':
					return 'unsupported';
				case 'InvalidRequest':
				case 'InvalidRecord':
				case 'InvalidSpaceUri':
				case 'RecordTooLarge':
					return 'invalid';
			}
		}
		if (!response.ok) return 'uncertain';
		const receipt = (await response.json()) as { uri?: string; cid?: string };
		if (
			receipt.uri === `${target.space}/${did}/${REPORT}/${rkey}` &&
			receipt.cid === toString(await create(CODEC_DCBOR, encode(record)))
		)
			return 'submitted';
	} catch {
		// Network and malformed responses cannot establish whether the write landed.
	}
	return 'uncertain';
}

export type Result = Awaited<ReturnType<typeof submit>>;
