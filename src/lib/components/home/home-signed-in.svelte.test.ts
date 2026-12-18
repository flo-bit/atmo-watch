import type { ReviewCardModel } from '@atmo-dev/kit/watch-data';
import { page } from 'vitest/browser';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { fixture } from '../sky/fixture';
import type { SkyPage } from '$lib/bluesky';
const sky = vi.hoisted(() => ({ friends: vi.fn(), goto: vi.fn() }));
vi.mock('$app/navigation', async (original) => ({
	...(await original<typeof import('$app/navigation')>()),
	goto: sky.goto
}));
vi.mock('$lib/bluesky.remote', () => ({
	loadPosts: async ({ sort }: { sort: string }) =>
		(sort === 'following' && sky.friends()) || { reviews: [], cursor: null, critics: false }
}));
vi.mock('$lib/review-interactions.remote', () => ({ likeReview: vi.fn(), unlikeReview: vi.fn() }));

import type { FriendActivity, FriendsHome } from '$lib/home-signed-in.server';
import HomeSignedIn from './HomeSignedIn.svelte';
import '../../../routes/layout.css';

const VIEWER = 'did:plc:viewer';

function review(n: number, did = 'did:plc:a'): ReviewCardModel {
	return {
		uri: `at://${did}/social.popfeed.feed.review/r${n}`,
		createdAt: '2026-12-01T00:00:00.000Z',
		author: { did, handle: `${did.slice(8)}.test` },
		media: { tmdbId: n, creativeWorkType: 'movie', title: `Film ${n}`, poster: null },
		rating: 8,
		isRevisit: false,
		text: `Review ${n}`,
		containsSpoilers: false,
		likeCount: 0,
		commentCount: 0
	};
}

const activity: FriendActivity = {
	uri: 'at://did:plc:a/social.popfeed.feed.review/r1',
	author: { did: 'did:plc:a', handle: 'a.test', displayName: 'Ada' },
	media: { tmdbId: 1, creativeWorkType: 'movie', title: 'Film 1', poster: null },
	watchedAt: '2026-12-01T12:00:00.000Z',
	rating: 9,
	isRevisit: true,
	hasText: true,
	kind: 'review'
};

function data(friends: Promise<FriendsHome>, overrides = {}) {
	return {
		did: VIEWER,
		popularThisWeek: [
			{ tmdbId: 50, creativeWorkType: 'movie' as const, title: 'Hit', poster: null }
		],
		recentReviews: { reviews: [review(1), review(2, 'did:plc:z')], cursor: null },
		viewer: { name: 'Viv', watchlist: [], hasLogged: true },
		friends,
		...overrides
	};
}

it("shows friends' activity and reviews, without repeating them below", async () => {
	render(HomeSignedIn, {
		data: data(
			Promise.resolve({
				activity: [activity],
				reviews: [review(1)],
				moreReviews: true,
				followsCount: 3,
				error: false
			}),
			{
				viewer: {
					name: 'Viv',
					hasLogged: true,
					watchlist: [{ tmdbId: 9, creativeWorkType: 'tv_show', title: 'Saved', poster: null }]
				}
			}
		)
	});

	await expect.element(page.getByRole('heading', { name: 'Welcome back, Viv.' })).toBeVisible();
	await expect.element(page.getByRole('heading', { name: 'New from friends' })).toBeVisible();
	await expect
		.element(
			page
				.getByRole('link', { name: /Film 1, rewatched by Ada, 4.5 out of 5 stars, with a review/ })
				.first()
		)
		.toHaveAttribute('href', '/profile/did:plc:a/review/r1');
	await expect.element(page.getByRole('heading', { name: 'Reviews from friends' })).toBeVisible();
	await expect
		.element(page.getByRole('link', { name: 'Show all reviews from friends' }))
		.toHaveAttribute('href', '/friends/reviews');
	await expect
		.element(page.getByRole('link', { name: 'Your watchlist' }))
		.toHaveAttribute('href', `/profile/${VIEWER}?tab=watchlist`);
	await expect
		.element(page.getByRole('link', { name: 'Saved' }))
		.toHaveAttribute('href', '/tv/9-saved');
	await expect.element(page.getByRole('heading', { name: 'Popular this week' })).toBeVisible();
	// Review 1 is a friend's review: shown once, under friends.
	expect(page.getByText('Review 1').all()).toHaveLength(1);
	await expect.element(page.getByText('Review 2')).toBeVisible();
	await expect.element(page.getByText(/None of the people/)).not.toBeInTheDocument();
});

it.each([390, 1440])(
	'keeps friends in two single rows as Bluesky arrives at %ipx',
	async (width) => {
		await page.viewport(width, 900);
		const pending = Promise.withResolvers<SkyPage>();
		sky.friends.mockReturnValueOnce(pending.promise);
		const reviews = [
			{
				...review(5),
				rating: 9,
				media: {
					...review(5).media,
					title: 'A very long movie title that must leave room for the review score'
				},
				text: 'A very long review. '.repeat(60)
			}
		];
		render(HomeSignedIn, {
			data: data(
				Promise.resolve({
					activity: Array.from({ length: 30 }, (_, i) => ({ ...activity, uri: activity.uri + i })),
					reviews,
					moreReviews: false,
					followsCount: 2,
					error: false
				}),
				{ bluesky: true }
			)
		});
		await expect.element(page.getByText('A very long review.', { exact: false })).toBeVisible();
		const recent = page.getByRole('heading', { name: 'Popular this week' }).element();
		const before = recent.getBoundingClientRect().top;
		pending.resolve({ reviews: [1, 2, 3, 4].map(fixture), cursor: null, critics: false });
		await expect
			.poll(() => document.querySelectorAll('[aria-label="Reviews from friends"] article').length)
			.toBe(5);
		for (const name of ['New from friends', 'Reviews from friends']) {
			const row = document.querySelector(`[aria-label="${name}"]`)!;
			expect(row.scrollWidth).toBeGreaterThan(row.clientWidth);
			expect(new Set([...row.children].map((c) => c.getBoundingClientRect().top)).size).toBe(1);
			expect(row.scrollHeight).toBeLessThanOrEqual(row.clientHeight + 1);
		}
		expect(recent.getBoundingClientRect().top).toBe(before);
		const cards = document.querySelectorAll('[aria-label="Reviews from friends"] article');
		for (const card of cards) {
			expect(card.firstElementChild!.getBoundingClientRect().width).toBe(48);
			expect(card.scrollHeight).toBeLessThanOrEqual(card.clientHeight + 1);
		}
		const rating = page.getByText('out of 5 stars', { exact: true }).element().parentElement!;
		expect(rating.textContent).toContain('4.5');
		const title = rating.parentElement!.querySelector('header a')!;
		expect(
			Math.abs(title.getBoundingClientRect().top - rating.getBoundingClientRect().top)
		).toBeLessThan(3);
		expect(
			title.getBoundingClientRect().right - parseFloat(getComputedStyle(title).paddingRight)
		).toBeLessThanOrEqual(rating.getBoundingClientRect().left);
		sky.goto.mockClear();
		await page.getByText('A very long review.', { exact: false }).click();
		expect(sky.goto).toHaveBeenCalledWith('/profile/did:plc:a/review/r5');
		if (width > 1000) {
			for (const label of ['activity from friends', 'reviews from friends']) {
				await page.getByRole('button', { name: `Next ${label}` }).click();
				await expect.element(page.getByRole('button', { name: `Previous ${label}` })).toBeEnabled();
			}
		}
	}
);

it('keeps friends outside the mixed preview in Recent reviews', async () => {
	const reviews = Array.from({ length: 13 }, (_, i) => review(i + 1));
	render(HomeSignedIn, {
		data: data(
			Promise.resolve({
				activity: [],
				reviews,
				moreReviews: false,
				followsCount: 1,
				error: false
			}),
			{ bluesky: true, recentReviews: { reviews, cursor: null } }
		)
	});
	await expect.element(page.getByRole('heading', { name: 'Reviews from friends' })).toBeVisible();
	const recent = page.getByRole('region', { name: 'Recent reviews' });
	await expect.element(recent.getByText('Review 13')).toBeVisible();
	await expect.element(recent.getByText('Review 1', { exact: true })).not.toBeInTheDocument();
});

it('says what a friend did when there are no stars', async () => {
	const entry = (n: number, extra: Partial<FriendActivity>): FriendActivity => ({
		...activity,
		uri: `at://did:plc:a/social.popfeed.feed.listItem/i${n}`,
		media: { ...activity.media, tmdbId: n, title: `Film ${n}` },
		rating: undefined,
		isRevisit: false,
		hasText: false,
		...extra
	});
	render(HomeSignedIn, {
		data: data(
			Promise.resolve({
				activity: [
					entry(11, { kind: 'watched' }),
					entry(12, { kind: 'review', hasText: true }),
					entry(13, { kind: 'liked' }),
					entry(14, { kind: 'watchlist' })
				],
				reviews: [],
				moreReviews: false,
				followsCount: 3,
				error: false
			})
		)
	});

	const card = (title: string) => page.getByRole('link', { name: title }).first();
	await expect.element(card('Film 11, watched by Ada')).toHaveTextContent('watched');
	await expect
		.element(card('Film 12, watched by Ada, with a review'))
		.toHaveTextContent('reviewed');
	await expect.element(card('Film 13, liked by Ada')).toHaveTextContent('liked');
	await expect.element(card("Film 14, added to Ada's watchlist")).toHaveTextContent('watchlisted');
	// One responsive row (no duplicate hidden grid). Stars replace the word.
	expect(page.getByText('watched', { exact: true }).all()).toHaveLength(1);
});

it.each([false, true])(
	'keeps new viewer onboarding with empty reviews (Bluesky %s)',
	async (bluesky) => {
		render(HomeSignedIn, {
			data: data(
				Promise.resolve({
					activity: [],
					reviews: [],
					moreReviews: false,
					followsCount: 40,
					error: false
				}),
				{
					bluesky,
					viewer: { name: null, watchlist: [], hasLogged: false }
				}
			)
		});

		await expect.element(page.getByRole('heading', { name: 'Welcome back.' })).toBeVisible();
		await expect
			.element(page.getByText('None of the people you follow log films here yet.'))
			.toBeVisible();
		await expect
			.element(page.getByRole('link', { name: 'Import from Letterboxd' }))
			.toHaveAttribute('href', '/import');
		await expect
			.element(page.getByRole('heading', { name: 'New from friends' }))
			.not.toBeInTheDocument();
		await expect
			.element(page.getByRole('heading', { name: 'Your watchlist' }))
			.not.toBeInTheDocument();
		await expect.element(page.getByRole('heading', { name: 'Recent reviews' })).toBeVisible();
	}
);

it('preserves the follow and import prompts when nobody is followed', async () => {
	render(HomeSignedIn, {
		data: data(
			Promise.resolve({
				activity: [],
				reviews: [],
				moreReviews: false,
				followsCount: 0,
				error: false
			}),
			{ bluesky: true, viewer: { name: null, watchlist: [], hasLogged: false } }
		)
	});
	await expect.element(page.getByText(/Follow people with your Atmosphere account/)).toBeVisible();
	await expect.element(page.getByRole('link', { name: 'Import from Letterboxd' })).toBeVisible();
});
it.each([false, true])('keeps follow errors visible (Bluesky %s)', async (bluesky) => {
	let finish: (value: FriendsHome) => void = () => {};
	render(HomeSignedIn, {
		data: data(new Promise<FriendsHome>((resolve) => (finish = resolve)), { bluesky })
	});

	await expect.element(page.getByLabelText('Loading what your friends watched')).toBeVisible();
	finish({ activity: [], reviews: [], moreReviews: false, followsCount: 0, error: true });
	await expect
		.element(page.getByText('Could not load what the people you follow watched.'))
		.toBeVisible();
	await expect
		.element(page.getByRole('link', { name: 'Import from Letterboxd' }))
		.not.toBeInTheDocument();
});

it("links to all friends' reviews only when there are more", async () => {
	render(HomeSignedIn, {
		data: data(
			Promise.resolve({
				activity: [],
				reviews: [review(1)],
				moreReviews: false,
				followsCount: 3,
				error: false
			})
		)
	});

	await expect.element(page.getByRole('heading', { name: 'Reviews from friends' })).toBeVisible();
	await expect
		.element(page.getByRole('link', { name: 'Show all reviews from friends' }))
		.not.toBeInTheDocument();
});
