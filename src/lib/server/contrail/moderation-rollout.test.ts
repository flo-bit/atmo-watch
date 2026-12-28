import { createRequire } from 'node:module';
import { expect, it, vi } from 'vitest';
import { Contrail, createIngestEvent, ingestRecords, isAccountHidden } from '@atmo-dev/contrail';
import { createSqliteDatabase } from '@atmo-dev/contrail/sqlite';
import { atmo } from '@atmo-dev/reporting';
import { config } from '$lib/contrail.config';
import { withMentions } from '../mentions';
import { applyWatchIndexes } from './indexes';
import { takenDown } from './access';
import { lexicons } from '../../../../lexicons/generated';

vi.mock('@atmo-dev/reporting', async (original) => {
	const lib = await original<typeof import('@atmo-dev/reporting')>();
	return { ...lib, atmo: lib.intake('did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', '@mods.example.com') };
});

const { WebSocketServer } = createRequire(import.meta.url)('ws');
const collection = 'tools.atmo.moderation.action';
const author = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb';
const inactive = 'did:plc:cccccccccccccccccccccccc';
const cid = 'bafyreifgvhihgctpr5sx3fyxhzcnp53q6qkfz2wh6mtqeqw5vrs43oqtba';
const createdAt = '2026-01-01T00:00:00.000Z';
const event = (rkey: string, action: string) => ({
	uri: `at://${atmo.group}/${collection}/${rkey}`,
	cid,
	value: {
		$type: collection,
		createdAt,
		action,
		subject: `at://${author}/community.lexicon.calendar.event/${rkey}`
	}
});

it('activates trust on the populated no-policy projection, reconciles and follows the same stream', async () => {
	const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
	await new Promise<void>((resolve) => server.once('listening', resolve));
	try {
		const service = `http://127.0.0.1:${server.address().port}`;
		const events = [event('3maaaaaaaaaa2', '!hide'), event('3maaaaaaaaaa3', '!takedown')];
		let listings = 0;
		vi.stubGlobal('fetch', async (input: URL | string) => {
			const url = new URL(input);
			if (url.origin === service) return new Response(null, { status: 426 });
			if (
				url.href.startsWith('https://pds.example.com/xrpc/com.atproto.repo.listRecords?') &&
				url.searchParams.get('repo') === atmo.group &&
				url.searchParams.get('collection') === collection
			) {
				listings++;
				return Response.json({ records: events });
			}
			throw new Error('Unexpected request');
		});
		let subscription = '';
		server.on(
			'connection',
			(socket: { send: (message: string) => void }, request: { url: string }) => {
				subscription = request.url;
				const payload = {
					$type: 'network.bsky.jetstream.subscribeEvents#commit',
					did: atmo.group,
					seq: 43,
					time: new Date().toISOString(),
					rev: '3maaaaaaaaaa5',
					collection,
					rkey: '3maaaaaaaaaa4',
					operation: 'create',
					cid,
					record: { $type: collection, createdAt, subject: author, action: '!takedown' }
				};
				socket.send(JSON.stringify({ $type: 'message', payload }));
			}
		);
		const db = createSqliteDatabase(':memory:');
		const options = {
			...withMentions(config, 'did:plc:vtoxifxivaabq2pw3x5srqt6'),
			lexicons,
			jetstreams: [service]
		};
		const old = new Contrail({ ...options, moderation: undefined });
		await old.init(db);
		expect(
			await db.prepare("SELECT value FROM _contrail_meta WHERE key='schema_fingerprint'").first()
		).toEqual({ value: 'fec1dc48ef832158:backfills-pending-v1' });
		await applyWatchIndexes(db);
		await ingestRecords(
			db,
			[
				createIngestEvent({
					did: author,
					collection: 'social.popfeed.feed.review',
					rkey: 'abc',
					operation: 'create',
					cid,
					timeUs: 1,
					value: { $type: 'social.popfeed.feed.review', text: 'Public', createdAt }
				})
			],
			old.config
		);
		await db.batch([
			db
				.prepare('INSERT INTO identities VALUES (?, ?, ?, 1)')
				.bind(atmo.group, 'mods.example.com', 'https://pds.example.com'),
			db
				.prepare("INSERT INTO account_state VALUES (?,0,'deleted','jetstream',?,41,1)")
				.bind(inactive, config.orderedSource!.epoch),
			db
				.prepare("INSERT INTO moderation_hidden(subject,kind) VALUES (?, 'account')")
				.bind(inactive),
			db.prepare('INSERT OR REPLACE INTO cursor VALUES (1,42)'),
			db
				.prepare("INSERT OR REPLACE INTO source_position VALUES (1,'jetstream',?,'42',1)")
				.bind(config.orderedSource!.epoch),
			db
				.prepare("INSERT OR REPLACE INTO _contrail_meta VALUES ('jetstream_v2_service',?)")
				.bind(service)
		]);
		const current = new Contrail(options);
		await current.init(db);
		await applyWatchIndexes(db);
		const position = () => db.prepare('SELECT cursor,epoch FROM source_position').first();
		expect(await position()).toEqual({ cursor: '42', epoch: config.orderedSource!.epoch });
		expect((await db.prepare('SELECT * FROM moderation_sources').all()).results).toEqual([
			{ did: atmo.group, moderator: 1, enforced: 1 }
		]);
		expect(await takenDown(db, author)).toBe(false);
		await current.ingest({ maxDrainMs: 1000 }, db);
		expect(listings).toBe(1);
		expect(subscription).toContain(collection);
		expect(await position()).toEqual({ cursor: '43', epoch: config.orderedSource!.epoch });
		expect(await takenDown(db, author)).toBe(true);
		expect(await isAccountHidden(db, author)).toBe(true);
		// Simulate an undo missed by Jetstream. Only the two calendar actions remain on the PDS.
		server.removeAllListeners('connection');
		await current.ingest({ maxDrainMs: 1000 }, db);
		expect(listings).toBe(2);
		expect(await takenDown(db, author)).toBe(false);
		expect(await isAccountHidden(db, author)).toBe(false);
		expect(await isAccountHidden(db, inactive)).toBe(true);
		expect(
			(await db.prepare('SELECT uri,cid FROM records_moderationAction ORDER BY uri').all()).results
		).toEqual(events.map(({ uri, cid }) => ({ uri, cid })));
		expect(await db.prepare('SELECT cid FROM records_review').first()).toEqual({ cid });
	} finally {
		vi.unstubAllGlobals();
		for (const client of server.clients) client.terminate();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});
