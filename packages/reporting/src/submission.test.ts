import { describe, expect, it, vi } from 'vitest';
import { encode } from '@atcute/cbor';
import { CODEC_DCBOR, create, toString } from '@atcute/cid';
import { intake, reasons, type Submission } from './index';
import { submit } from './server';
import { submissions } from './client';

const team = intake('did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', '@mods.example.com');
const did = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb';
const digest = async (value: object) => toString(await create(CODEC_DCBOR, encode(value)));
const subject = {
	uri: 'at://did:plc:cccccccccccccccccccccccc/community.example.calendar.event/abc',
	cid: await digest({ title: 'A different app' })
};
const details = { reasonType: reasons[2], reason: '  private text  ' };
const input: Submission = { viewer: did, version: team.version, subject, ...details };

function fixture(grantedScope = [team.scope]) {
	const handler = vi.fn(async (_path: string, init: RequestInit) => {
		const { space, repo, collection, rkey, record } = JSON.parse(String(init.body));
		return Response.json({
			uri: `${space}/${repo}/${collection}/${rkey}`,
			cid: await digest(record)
		});
	});
	const permissions = vi.fn(async () => ({ did, grantedScope }));
	const viewer = { did, session: { did }, client: { handler }, permissions };
	const confirm = vi.fn(async () => true);
	return { viewer, handler, confirm, send: (data = input) => submit(team, viewer, data, confirm) };
}

describe('direct private intake', () => {
	it('accepts only the exact create token, independent of parameter order', () => {
		const scope =
			'space:tools.atmo.moderation.intake?authority=did:plc:aaaaaaaaaaaaaaaaaaaaaaaa&skey=self&collection=tools.atmo.moderation.appeal&collection=tools.atmo.moderation.report&action=create';
		expect(team.scope).toBe(scope);
		expect(team.granted(['atproto', scope.replace('action=create', 'action=delete')])).toBe(false);
		expect(team.granted(`${scope}&action=delete`)).toBe(false);
		expect(team.granted(scope.replace('skey=self&', 'skey=*&'))).toBe(false);
		expect(team.granted(scope.replace(team.group, did))).toBe(false);
		expect(team.granted(scope.replace('collection=tools.atmo.moderation.appeal&', ''))).toBe(false);
		expect(team.granted('space:*')).toBe(false);
		expect(
			team.granted(
				`atproto ${scope.split('?')[0]}?${scope.split('?')[1].split('&').reverse().join('&')}`
			)
		).toBe(true);
	});

	it('sends one whitelisted record to the authenticated reporter PDS, never product or caller fields', async () => {
		const { handler, confirm, send } = fixture();
		const extra = {
			...input,
			actor: 'bad',
			product: 'calendar',
			space: 'wrong',
			subject: { ...subject, secret: 'bad' }
		};
		expect(await send(extra)).toBe('submitted');
		expect(handler).toHaveBeenCalledOnce();
		const [method, init] = handler.mock.calls[0];
		expect(method).toBe('/xrpc/com.atproto.space.createRecord');
		expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
		expect(JSON.parse(String(init.body))).toEqual({
			space: `at:space/${team.group}/tools.atmo.moderation.intake/self`,
			repo: did,
			collection: 'tools.atmo.moderation.report',
			rkey: expect.stringMatching(/^[a-f0-9-]{36}$/),
			record: {
				$type: 'tools.atmo.moderation.report',
				subject: subject.uri,
				subjectCid: subject.cid,
				reasonType: details.reasonType,
				reason: 'private text',
				createdAt: expect.any(String)
			}
		});
		expect(confirm).toHaveBeenCalledWith(
			subject,
			expect.objectContaining({ collection: 'community.example.calendar.event' })
		);
	});

	it('does not send on a session, grant, subject or destination mismatch', async () => {
		const { viewer, send, confirm, handler } = fixture();
		expect(await send({ ...input, version: 'old' })).toBe('changed');
		expect(await send({ ...input, viewer: team.group })).toBe('session');
		expect(await send({ ...input, reason: 'x'.repeat(2001) })).toBe('invalid');
		expect(await send({ ...input, reasonType: 'other' } as unknown as Submission)).toBe('invalid');
		for (const bad of [
			{ ...subject, cid: 'fake' },
			{ ...subject, uri: 'at:space/a/b/c' },
			{ ...subject, uri: `at://${did}/org.example.post/me` }
		]) {
			expect(await send({ ...input, subject: bad })).toBe('invalid');
		}
		confirm.mockResolvedValueOnce(false);
		expect(await send()).toBe('stale');
		viewer.permissions.mockResolvedValueOnce({ did, grantedScope: ['atproto'] });
		expect(await send()).toBe('permission');
		viewer.permissions.mockResolvedValueOnce({ did: team.group, grantedScope: [team.scope] });
		expect(await send()).toBe('session');
		viewer.session.did = team.group;
		expect(await send()).toBe('session');
		expect(handler).not.toHaveBeenCalled();
	});

	it.each([
		['RateLimitExceeded', 'limited'],
		['MethodNotImplemented', 'unsupported'],
		['ScopeMissing', 'revoked'],
		['InvalidRecord', 'invalid']
	])('classifies %s without forwarding the private error or retrying', async (error, status) => {
		const { handler, send } = fixture();
		handler.mockResolvedValueOnce(
			Response.json({ error, message: 'private text' }, { status: 400 })
		);
		expect(await send()).toBe(status);
		expect(handler).toHaveBeenCalledOnce();
	});

	it('allows a deliberate retry after a confirmed refusal, not while pending or after success', async () => {
		const pending = Promise.withResolvers<'submitted'>();
		const send = vi.fn().mockResolvedValueOnce('unavailable').mockReturnValue(pending.promise);
		const guard = submissions(send);
		const context = { viewer: did, subject, target: team };
		expect((await guard(context, details))?.message).toContain('unavailable');
		const first = guard(context, details);
		expect((await guard(context, details))?.message).toContain('may already');
		pending.resolve('submitted');
		expect(await first).toBeUndefined();
		expect((await guard(context, { ...details, reason: 'new draft' }))?.message).toContain(
			'already reported'
		);
		expect(send).toHaveBeenCalledTimes(2);
		await guard({ ...context, viewer: team.group }, details);
		await guard(
			{ ...context, subject: { ...subject, cid: await digest({ updated: true }) } },
			details
		);
		expect(send).toHaveBeenCalledTimes(4);
	});

	it.each(['timeout', 'redirect', 'cid', 'uri', 'malformed', 'server error'])(
		'does not retry or disclose details after %s',
		async (failure) => {
			const { handler, send } = fixture();
			const original = handler.getMockImplementation()!;
			handler.mockImplementation(async (path, init) => {
				if (failure === 'timeout') throw new Error('private text');
				if (failure === 'redirect') return Response.redirect('https://bad.example/', 307);
				if (failure === 'malformed') return new Response('private text');
				if (failure === 'server error')
					return Response.json({ error: 'private text' }, { status: 500 });
				const result = (await (await original(path, init)).json()) as object;
				return Response.json({ ...result, [failure]: 'wrong' });
			});
			const guarded = submissions(send);
			const context = { viewer: did, subject, target: team };
			const result = await guarded(context, details);
			expect(result?.message).toContain('may already');
			expect(JSON.stringify(result)).not.toContain('private text');
			expect(await guarded(context, details)).toEqual(result);
			expect(handler).toHaveBeenCalledOnce();
		}
	);
});
