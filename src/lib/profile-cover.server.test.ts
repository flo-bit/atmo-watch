import { beforeEach, describe, expect, it, vi } from 'vitest';

const DID = 'did:plc:alice';
const PROFILE = 'social.popfeed.actor.profile';
const blob = { $type: 'blob', ref: { $link: 'bafynew' }, mimeType: 'image/jpeg', size: 10 };
const mocks = vi.hoisted(() => ({
	locals: {} as Record<string, unknown>,
	authenticatedPost: vi.fn(),
	editor: vi.fn()
}));

vi.mock('$app/server', () => ({
	command: (...args: unknown[]) =>
		Object.assign(args.at(-1) as object, { __: { type: 'command' } }),
	getRequestEvent: () => ({ locals: mocks.locals })
}));
vi.mock('$lib/contrail-client.server', () => ({
	contrail: { authenticated: () => ({ post: mocks.authenticatedPost }) }
}));
vi.mock('$lib/tmdb.server', () => ({ getMediaArtworkEditor: mocks.editor }));

import { loadCoverBackdrops, resetProfileCover, setProfileCover } from './profile-cover.remote';

type Write = { method: string; input: Record<string, unknown> };
const setCover = setProfileCover as unknown as (input: {
	creativeWorkType: 'movie' | 'tv_show';
	tmdbId: number;
	path: string;
}) => Promise<unknown>;
const reset = resetProfileCover as unknown as () => Promise<unknown>;
const backdrops = loadCoverBackdrops as unknown as (input: {
	creativeWorkType: 'movie' | 'tv_show';
	tmdbId: number;
}) => Promise<string[]>;

function setup(existing: Record<string, unknown> | null, images: number[] = [1000]) {
	const writes: Write[] = [];
	const uploads: Blob[] = [];
	mocks.locals = {
		did: DID,
		client: {
			get: vi.fn(async () =>
				existing
					? {
							ok: true,
							data: { uri: `at://${DID}/${PROFILE}/self`, cid: 'cid-1', value: existing }
						}
					: { ok: false, status: 400, data: { error: 'RecordNotFound', message: 'not found' } }
			),
			post: vi.fn(async (_method: string, { input }: { input: Blob }) => {
				uploads.push(input);
				return { ok: true, data: { blob } };
			})
		}
	};
	mocks.authenticatedPost.mockImplementation(async (method: string, { input }: Write) => {
		writes.push({ method, input });
		return { ok: true, data: { uri: `at://${DID}/${PROFILE}/self`, cid: 'cid-2' } };
	});
	const fetches: string[] = [];
	const sizes = [...images];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) => {
			fetches.push(url);
			return new Response(new Uint8Array(sizes.shift() ?? 1000), {
				headers: { 'content-type': 'image/jpeg' }
			});
		})
	);
	return { writes, uploads, fetches };
}

const film = { creativeWorkType: 'movie' as const, tmdbId: 603 };

beforeEach(() => {
	vi.clearAllMocks();
	mocks.editor.mockResolvedValue({
		backdrops: [
			{ source: 'tmdb', path: '/a.jpg' },
			{ source: 'tmdb', path: '/b.jpg' }
		]
	});
});

describe('profile cover', () => {
	it('lists TMDB backdrops', async () => {
		setup(null);
		expect(await backdrops(film)).toEqual(['/a.jpg', '/b.jpg']);
	});

	it('keeps every other field and swaps on the existing record', async () => {
		const existing = {
			$type: PROFILE,
			displayName: 'Alice',
			description: 'films',
			externalLinks: [{ service: 'Letterboxd', url: 'https://letterboxd.com/alice' }],
			createdAt: '2024-01-01T00:00:00.000Z',
			bannerUrl: 'https://example.com/old.jpg',
			somethingNew: { kept: true }
		};
		const { writes, fetches } = setup(existing);
		await setCover({ ...film, path: '/b.jpg' });

		expect(fetches).toEqual(['https://image.tmdb.org/t/p/w1280/b.jpg']);
		expect(writes).toEqual([
			{
				method: 'com.atproto.repo.putRecord',
				input: {
					repo: DID,
					collection: PROFILE,
					rkey: 'self',
					swapRecord: 'cid-1',
					record: {
						$type: PROFILE,
						displayName: 'Alice',
						description: 'films',
						externalLinks: existing.externalLinks,
						createdAt: existing.createdAt,
						somethingNew: { kept: true },
						banner: blob
					}
				}
			}
		]);
	});

	it('creates a profile with just the banner and createdAt', async () => {
		const { writes } = setup(null);
		await setCover({ ...film, path: '/a.jpg' });

		expect(writes).toHaveLength(1);
		expect(writes[0].method).toBe('com.atproto.repo.createRecord');
		expect(writes[0].input).toMatchObject({ repo: DID, collection: PROFILE, rkey: 'self' });
		expect(Object.keys(writes[0].input.record as object).sort()).toEqual([
			'$type',
			'banner',
			'createdAt'
		]);
	});

	it('falls back to a smaller size over the 1 MB limit', async () => {
		const { fetches, uploads } = setup(null, [1_200_000, 400_000]);
		await setCover({ ...film, path: '/a.jpg' });

		expect(fetches).toEqual([
			'https://image.tmdb.org/t/p/w1280/a.jpg',
			'https://image.tmdb.org/t/p/w780/a.jpg'
		]);
		expect(uploads[0].size).toBe(400_000);
		expect(uploads[0].type).toBe('image/jpeg');
	});

	it('rejects a backdrop that is not one of the title’s', async () => {
		const { writes } = setup(null);
		await expect(setCover({ ...film, path: '/other.jpg' })).rejects.toMatchObject({ status: 400 });
		expect(writes).toEqual([]);
	});

	it('reset removes banner and bannerUrl and keeps the rest', async () => {
		const { writes } = setup({
			$type: PROFILE,
			displayName: 'Alice',
			banner: blob,
			bannerUrl: 'https://example.com/old.jpg',
			createdAt: '2024-01-01T00:00:00.000Z'
		});
		await reset();

		expect(writes).toEqual([
			{
				method: 'com.atproto.repo.putRecord',
				input: expect.objectContaining({
					swapRecord: 'cid-1',
					record: {
						$type: PROFILE,
						displayName: 'Alice',
						createdAt: '2024-01-01T00:00:00.000Z'
					}
				})
			}
		]);
	});

	it('reset without a profile or banner writes nothing', async () => {
		const { writes } = setup(null);
		await reset();
		setup({ $type: PROFILE, displayName: 'Alice' });
		await reset();
		expect(writes).toEqual([]);
		expect(mocks.authenticatedPost).not.toHaveBeenCalled();
	});

	it('requires a session', async () => {
		setup(null);
		mocks.locals = {};
		await expect(reset()).rejects.toMatchObject({ status: 401 });
	});
});
