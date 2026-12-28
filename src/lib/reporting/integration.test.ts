import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
	createIngestEvent,
	ingestRecords,
	isAccountHidden,
	type Database
} from '@atmo-dev/contrail';
import { createSqliteDatabase } from '@atmo-dev/contrail/sqlite';
import { atmo, reasons, recordSubject } from '@atmo-dev/reporting';
import { config } from '$lib/contrail.config';
import { ensureInit, handleContrailRequest } from '$lib/server/contrail/runtime';
import { takenDown } from '$lib/server/contrail/access';
import { handle } from '../../hooks.server';
import { POST } from '../../routes/api/reports/+server';
import { confirmNative, reportAccess } from './policy.server';
import { send } from './send';
import { route } from './routes';

// Real installed Contrail, synthetic team, no authorization, network, cron or user repository.
vi.mock('@atmo-dev/reporting', async (original) => {
	const lib = await original<typeof import('@atmo-dev/reporting')>();
	return { ...lib, atmo: lib.intake('did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', '@mods.example.com') };
});
const env = vi.hoisted(() => ({ ORIGIN: 'https://atmo.watch', WATCH_REPORTING: 'direct' }));
vi.mock('$env/dynamic/private', () => ({ env }));
vi.mock('$app/environment', () => ({ dev: false, building: false, browser: false }));
const permissions = vi.hoisted(() => vi.fn());
vi.mock('$lib/atproto', () => ({
	atproto: {
		handle: ({ event, resolve }: Parameters<typeof handle>[0]) => resolve(event),
		api: { getPermissions: permissions }
	}
}));
const viewer = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb';
const author = 'did:plc:cccccccccccccccccccccccc';
const cid = 'bafyreifgvhihgctpr5sx3fyxhzcnp53q6qkfz2wh6mtqeqw5vrs43oqtba';
const otherCid = 'bafyreicgvhihgctpr5sx3fyxhzcnp53q6qkfz2wh6mtqeqw5vrs43oqtba';
const uri = `at://${author}/social.popfeed.feed.review/abc`;
const subject = { uri, cid };
const createdAt = '2026-01-01T00:00:00.000Z';
const moderation = 'tools.atmo.moderation.action';
const key = '3maaaaaaaaaa2';
const handler = vi.fn();
const network = vi.fn();
let db: Database;
let binding: D1Database;
let time = 0;

async function ingest(
	did: string,
	collection: string,
	rkey: string,
	value?: object,
	revision = cid
) {
	const runtime = await ensureInit(binding);
	await ingestRecords(
		db,
		[
			createIngestEvent({
				did,
				collection,
				rkey,
				operation: value ? 'create' : 'delete',
				...(value ? { cid: revision, value: { $type: collection, createdAt, ...value } } : {}),
				timeUs: ++time
			})
		],
		runtime.config
	);
}

beforeEach(async () => {
	vi.stubGlobal('fetch', network.mockReset().mockRejectedValue(new Error('No external network')));
	db = createSqliteDatabase(':memory:');
	binding = db as unknown as D1Database;
	handler.mockReset().mockResolvedValue(new Response('private failure', { status: 501 }));
	permissions.mockReset().mockResolvedValue({ did: viewer, grantedScope: ['atproto', atmo.scope] });
	for (const kind of ['review', 'list', 'comment']) {
		await ingest(author, `social.popfeed.feed.${kind}`, 'abc', {
			text: 'Public',
			name: 'Movies',
			creativeWorkType: 'movie',
			identifiers: { tmdbId: '123' },
			rating: 7
		});
	}
});
afterEach(() => {
	env.WATCH_REPORTING = 'direct';
	vi.unstubAllGlobals();
	expect(network).not.toHaveBeenCalled();
});

function post(
	target = subject,
	origin = 'https://atmo.watch',
	host = 'https://atmo.watch',
	reason = 'private text'
) {
	const url = new URL('/api/reports', host);
	const request = new Request(url, {
		method: 'POST',
		headers: { origin, 'content-type': 'application/json' },
		body: JSON.stringify({
			viewer,
			version: atmo.version,
			subject: target,
			reasonType: reasons[0],
			reason
		})
	});
	return POST({
		url,
		request,
		platform: { env: { DB: binding } },
		locals: { did: viewer, session: { did: viewer }, client: { handler } }
	} as never);
}

it.each(['review', 'list', 'comment'])(
	'confirms the exact public %s irrespective of originating client and never exposes PDS failures',
	async (kind) => {
		const target = { uri: `at://${author}/social.popfeed.feed.${kind}/abc`, cid };
		expect(route(target, viewer)).toMatchObject({ kind, subject: target });
		const response = await post(target);
		expect(response.headers.get('cache-control')).toBe('private, no-store');
		expect(await response.json()).toBe('unsupported');
		expect(handler).toHaveBeenCalledOnce();
		expect(JSON.parse(handler.mock.calls[0][1].body).record).toMatchObject({
			subject: target.uri,
			subjectCid: cid
		});
		expect(await takenDown(db, author)).toBe(false);
		expect(await isAccountHidden(db, author)).toBe(false);
	}
);

it('sends Bluesky posts to Bluesky only and refuses unknown, stale, malformed or cross-origin input', async () => {
	const postUri = `at://${author}/app.bsky.feed.post/abc`;
	expect(route({ uri: postUri })).toEqual({
		kind: 'post',
		url: `https://bsky.app/profile/${author}/post/abc`
	});
	for (const content of [
		{ uri },
		{ uri, cid: 'optimistic' },
		{ uri: uri + '?fragment', cid },
		{ uri: `at://${author}/org.other.record/abc`, cid }
	]) {
		expect(route(content)).toBeUndefined();
	}
	expect(route(subject, author)).toBeUndefined();
	for (const target of [
		{ uri: postUri, cid },
		{ uri: uri + 'missing', cid },
		{ uri, cid: otherCid }
	]) {
		expect(await (await post(target)).json()).toBe('stale');
	}
	expect(await (await post(subject, 'https://evil.example')).json()).toBe('unavailable');
	expect(
		await (await post(subject, 'https://preview.example', 'https://preview.example')).json()
	).toBe('unavailable');
	expect(await (await post(subject, undefined, undefined, 'x'.repeat(25000))).json()).toBe(
		'invalid'
	);
	permissions.mockResolvedValueOnce({ did: viewer, grantedScope: ['atproto'] });
	expect(await (await post()).json()).toBe('permission');
	expect(handler).not.toHaveBeenCalled();
});

it('reveals only the matching viewer’s exact grant, with no lookup for anonymous or disabled requests', async () => {
	const origin = env.ORIGIN;
	expect(await reportAccess('https://preview.example', viewer)).toBeNull();
	const off = { granted: false, version: atmo.version };
	expect(await reportAccess(origin, null)).toEqual(off);
	expect(permissions).not.toHaveBeenCalled();
	expect(await reportAccess(origin, viewer)).toEqual({ ...off, granted: true });
	permissions.mockResolvedValueOnce({ did: viewer, grantedScope: ['space:*'] });
	expect(await reportAccess(origin, viewer)).toEqual(off);
	permissions.mockResolvedValueOnce({ did: author, grantedScope: [atmo.scope] });
	expect(await reportAccess(origin, viewer)).toBeNull();
	permissions.mockRejectedValueOnce(new Error('private failure'));
	expect(await reportAccess(origin, viewer)).toBeNull();
	permissions.mockClear();
	env.WATCH_REPORTING = '';
	expect(await reportAccess(origin, viewer)).toBeNull();
	expect(await reportAccess(origin, null)).toBeNull();
	const refused = await post();
	expect(await refused.json()).toBe('unavailable');
	expect(refused.headers.get('cache-control')).toBe('private, no-store');
	expect(permissions).not.toHaveBeenCalled();
	expect(handler).not.toHaveBeenCalled();
});

it('does not expose the generic OAuth login that defaults to the metadata maximum', async () => {
	const url = new URL('/oauth/login', env.ORIGIN);
	const resolve = vi.fn();
	const response = await handle({
		event: { url, request: new Request(url, { method: 'POST' }), locals: {} },
		resolve
	} as never);
	expect(response.status).toBe(404);
	expect(resolve).not.toHaveBeenCalled();
});

it.each([true, false])(
	'keeps signed-in HTML and __data.json private (navigation: %s)',
	async (isDataRequest) => {
		const url = new URL(isDataRequest ? '/profile/test/__data.json' : '/profile/test', env.ORIGIN);
		const response = await handle({
			event: { url, isDataRequest, locals: { did: viewer }, platform: { env: { DB: binding } } },
			resolve: async () =>
				new Response('viewer', {
					headers: {
						'content-type': isDataRequest ? 'application/json' : 'text/html; charset=utf-8',
						'cache-control': 'public, max-age=60'
					}
				})
		} as never);
		expect(response.headers.get('cache-control')).toBe('private, no-store');
		expect(await response.text()).toBe('viewer');
	}
);

it.each([403, 503])(
	'recognizes only marked pre-dispatch %s refusals, never ambiguous gateway errors',
	async (status) => {
		if (status === 403)
			await ingest(atmo.group, moderation, key, { subject: viewer, action: '!takedown' });
		const resolve = vi.fn();
		const refusal = await handle({
			event: {
				locals: { did: viewer },
				platform: status === 403 ? { env: { DB: binding } } : undefined,
				route: { id: '/api/reports' },
				request: new Request(`${env.ORIGIN}/api/reports`, { method: 'POST' })
			},
			resolve
		} as never);
		expect(resolve).not.toHaveBeenCalled();
		expect(refusal.status).toBe(status);
		expect(refusal.headers.get('cache-control')).toBe('private, no-store');
		const transport = vi
			.fn()
			.mockResolvedValueOnce(refusal)
			.mockResolvedValueOnce(Response.json('unavailable', { status }));
		vi.stubGlobal('fetch', transport);
		const context = { viewer, target: atmo, subject: { uri: `${uri}${status}`, cid } };
		const details = { reasonType: reasons[0] };
		expect((await send(context, details))?.message).toContain('unavailable');
		expect(transport).toHaveBeenCalledOnce();
		expect((await send(context, details))?.message).toContain('may already');
		expect((await send(context, details))?.message).toContain('may already');
		expect(transport).toHaveBeenCalledTimes(2);
	}
);

async function access(did: string | null) {
	return handle({
		event: { locals: { did }, platform: { env: { DB: binding } } },
		resolve: async () => new Response('application')
	} as never);
}

it('projects trusted version and URI actions without restricting access or unrelated records', async () => {
	expect(config.moderation).toEqual({ moderators: [atmo.group], reports: false });
	const visible = () => confirmNative(db)(subject, recordSubject(subject)!);
	expect(await visible()).toBe(true);
	await ingest(atmo.group, moderation, key, {
		subject: uri,
		subjectCid: otherCid,
		action: '!takedown'
	});
	expect(await visible()).toBe(true);
	await ingest(
		atmo.group,
		moderation,
		key,
		{ subject: uri, subjectCid: cid, action: '!takedown' },
		otherCid
	);
	expect(await visible()).toBe(false);
	expect(await (await post()).json()).toBe('stale');
	const list = { uri: `at://${author}/social.popfeed.feed.list/abc`, cid };
	expect(await confirmNative(db)(list, recordSubject(list)!)).toBe(true);
	expect((await access(author)).status).toBe(200);
	await ingest(atmo.group, moderation, key);
	expect(await visible()).toBe(true);
	await ingest(atmo.group, moderation, key, { subject: uri, action: '!hide' });
	expect(await visible()).toBe(false);
	expect(handler).not.toHaveBeenCalled();
});

it('fails closed on missing account state without blocking anonymous requests', async () => {
	const resolve = vi.fn(async () => new Response('application'));
	const response = await handle({ event: { locals: { did: author } }, resolve } as never);
	expect(response.status).toBe(503);
	expect(resolve).not.toHaveBeenCalled();
	expect((await access(null)).status).toBe(200);
});

it('only a current team DID takedown denies signed-in Watch access, until undo', async () => {
	await ingest(viewer, moderation, key, { subject: author, action: '!takedown' });
	expect((await access(author)).status).toBe(200);
	await ingest(atmo.group, moderation, key, { subject: author, action: '!hide' });
	expect(await isAccountHidden(db, author)).toBe(true);
	expect((await access(author)).status).toBe(200);
	await ingest(atmo.group, moderation, '3maaaaaaaaaa3', { subject: author, action: 'spam' });
	await ingest(atmo.group, moderation, '3maaaaaaaaaa4', {
		subject: author,
		action: '!takedown',
		createdAt: '2020-01-01T00:00:00.000Z',
		expiresAt: '2020-01-02T00:00:00.000Z'
	});
	expect((await access(author)).status).toBe(200);
	await ingest(atmo.group, moderation, '3maaaaaaaaaa5', { subject: author, action: '!takedown' });
	const refusal = await access(author);
	expect(refusal.status).toBe(403);
	expect(refusal.headers.get('cache-control')).toBe('private, no-store');
	expect(await refusal.text()).toContain('/oauth/logout');
	expect((await access(viewer)).status).toBe(200);
	expect((await access(null)).status).toBe(200);
	const response = await handleContrailRequest(
		new Request(
			'https://watch.example/xrpc/watch.atmo.review.getRatingSummary?creativeWorkType=movie&tmdbId=123'
		),
		binding
	);
	expect(await response.json()).toEqual({ count: 0 });
	await ingest(atmo.group, moderation, '3maaaaaaaaaa5');
	expect((await access(author)).status).toBe(200);
	expect(await isAccountHidden(db, author)).toBe(true);
});
