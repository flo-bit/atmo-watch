import { CODEC_DCBOR, fromString, toString } from '@atcute/cid';
import { isDid, isHandle, isNsid, isRecordKey } from '@atcute/lexicons/syntax';
import { hasExactScope } from '@svelte-atproto/oauth/permissions';

export const REPORT = 'tools.atmo.moderation.report';
const APPEAL = 'tools.atmo.moderation.appeal';
const INTAKE = 'tools.atmo.moderation.intake';

/** Operator-selected identity, never taken from a request, record or handle lookup. */
export function intake(group: string, recipient: string) {
	if (!isDid(group) || !recipient.startsWith('@') || !isHandle(recipient.slice(1))) {
		throw new TypeError('Invalid report destination');
	}
	const scope = `space:${INTAKE}?authority=${group}&skey=self&collection=${APPEAL}&collection=${REPORT}&action=create`;
	return Object.freeze({
		group,
		recipient,
		space: `at:space/${group}/${INTAKE}/self`,
		scope,
		version: JSON.stringify(['direct', group, recipient]),
		granted: (tokens: string | readonly string[]) => hasExactScope(tokens, scope),
		/** Metadata maximum, not the scope to pass to startLogin. */
		permissions: (maximum: string) => ({
			scope: `${maximum} ${scope}`,
			replayGrantedScopes: [scope]
		})
	});
}

export type Intake = ReturnType<typeof intake>;
export const atmo = intake('did:plc:yk5bfk7xzezvcoyfr36wv2r3', '@moderation.atmo.foundation');
export type Subject = { uri: string; cid: string };
export const reasons = [
	'com.atproto.moderation.defs#reasonSpam',
	'com.atproto.moderation.defs#reasonViolation',
	'com.atproto.moderation.defs#reasonOther'
] as const;
export type Details = { reasonType: (typeof reasons)[number]; reason?: string };
export type Submission = { viewer: string; version: string; subject: Subject } & Details;

/** Only canonical public record addresses. The consuming app still has to allow and confirm them. */
export function publicRecord(uri: string) {
	if (typeof uri !== 'string' || uri.length > 4096) return;
	const match = /^at:\/\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(uri);
	if (!match) return;
	const [, did, collection, rkey] = match;
	if (isDid(did) && isNsid(collection) && isRecordKey(rkey)) return { did, collection, rkey };
}

export function recordSubject(subject: Subject) {
	const record = publicRecord(subject.uri);
	if (!record || typeof subject.cid !== 'string' || subject.cid.length > 256) return;
	try {
		const cid = fromString(subject.cid);
		if (cid.codec === CODEC_DCBOR && toString(cid) === subject.cid) return record;
	} catch {
		// An unconfirmed / optimistic record is not a reportable revision.
	}
}
