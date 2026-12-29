import { page } from 'vitest/browser';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import Review from './+page.svelte';
import '../../../../layout.css';

const mocks = vi.hoisted(() => ({ invalidateAll: vi.fn(), createReviewComment: vi.fn() }));
vi.mock('$app/navigation', async (original) => ({
	...(await original<object>()),
	invalidateAll: mocks.invalidateAll
}));
vi.mock('$lib/comment-write.remote', () => ({ createReviewComment: mocks.createReviewComment }));
vi.mock('$app/state', () => ({
	page: {
		params: { actor: 'alice.test', rkey: 'entry' },
		url: new URL(
			'http://localhost/profile/alice.test/review/entry?comments=2&replies=2#comments-heading'
		)
	}
}));
const author = { did: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', handle: 'alice.test' };
const cid = 'bafyreifgvhihgctpr5sx3fyxhzcnp53q6qkfz2wh6mtqeqw5vrs43oqtba';
const review = {
	uri: `at://${author.did}/social.popfeed.feed.review/entry`,
	cid,
	author,
	media: { creativeWorkType: 'movie', tmdbId: 1, title: 'Film', poster: null },
	createdAt: '2026-03-01T03:02:21Z',
	rating: 4,
	text: 'Review text'
};
const direct = {
	uri: `at://${author.did}/social.popfeed.feed.comment/root`,
	cid,
	author,
	createdAt: review.createdAt,
	parentUri: review.uri,
	rootUri: null,
	text: 'Still here'
};
function data(overrides: object = {}) {
	return {
		did: null,
		review,
		likeCount: 7,
		commentCount: 603,
		commentPage: 2,
		commentPages: 4,
		replyPage: 2,
		commentsIncomplete: false,
		comments: [direct],
		...overrides
	} as never;
}

it('retries the current page repeatedly, keeping likes, reporting and navigation', async () => {
	await page.viewport(390, 844);
	const load = vi.fn(() => data({ commentsIncomplete: true }));
	const view = render(Review, { data: load() });
	mocks.invalidateAll.mockImplementation(() => view.rerender({ data: load() }));
	await expect.element(page.getByText('Still here')).toBeVisible();
	await expect.element(page.getByRole('heading', { name: 'Comments 603' })).toBeVisible();
	await expect
		.element(page.getByRole('button', { name: 'More options for this comment' }))
		.toBeVisible();
	await expect
		.element(page.getByRole('button', { name: 'More options for this review' }))
		.toBeVisible();
	await expect
		.element(page.getByRole('link', { name: 'Earlier replies' }))
		.toHaveAttribute('href', '/profile/alice.test/review/entry?comments=2#comments-heading');
	await expect.element(page.getByRole('button', { name: /7 likes/ })).toBeVisible();
	const nav = page.getByRole('navigation', { name: 'Comment pages' });
	for (const [name, number] of [
		['previous', 1],
		['next', 3]
	] as const) {
		await expect
			.element(nav.getByRole('link', { name }))
			.toHaveAttribute(
				'href',
				`/profile/alice.test/review/entry?comments=${number}#comments-heading`
			);
	}
	const retry = page.getByRole('button', { name: 'Retry' });
	await retry.click();
	expect(load).toHaveBeenCalledTimes(2);
	load.mockReturnValue(
		data({
			comments: [direct, { ...direct, uri: 'reply', parentUri: direct.uri, text: 'Recovered' }]
		})
	);
	await retry.click();
	await expect.element(page.getByText('Recovered')).toBeVisible();
	expect(load).toHaveBeenCalledTimes(3);
	await expect.element(retry).not.toBeInTheDocument();
});

it.each(['comment', 'reply'])(
	'counts a new %s once when refreshed on a later page',
	async (kind) => {
		const did = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb';
		const view = render(Review, { data: data({ did }) });
		const reply = kind === 'reply';
		mocks.createReviewComment.mockResolvedValue({
			uri: `at://${did}/social.popfeed.feed.comment/new`,
			createdAt: '2026-04-01T00:00:00Z',
			text: 'New text',
			parentUri: reply ? direct.uri : review.uri,
			rootUri: reply ? direct.uri : null
		});
		const refresh = Promise.withResolvers<void>();
		mocks.invalidateAll.mockImplementation(async () => {
			await refresh.promise;
			// The new record is on another page, but already included in the global count.
			await view.rerender({ data: data({ did, commentCount: 604 }) });
		});
		if (reply) await page.getByRole('button', { name: 'Reply', exact: true }).click();
		await page.getByRole('textbox').last().fill('New text');
		await page
			.getByRole('button', { name: reply ? 'Reply' : 'Comment', exact: true })
			.last()
			.click();
		await expect.element(page.getByText('New text', { exact: true })).toBeVisible();
		const heading = page.getByRole('heading', { name: 'Comments 604' });
		await expect.element(heading).toBeVisible();
		refresh.resolve();
		await mocks.invalidateAll.mock.results.at(-1)!.value;
		await expect.element(heading).toBeVisible();
		await expect.element(page.getByText('New text', { exact: true })).toBeVisible();
	}
);
