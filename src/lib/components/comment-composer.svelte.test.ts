import { page, userEvent } from 'vitest/browser';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import CommentComposer from './CommentComposer.svelte';
import '../../routes/layout.css';

const mocks = vi.hoisted(() => ({ createReviewComment: vi.fn(), invalidateAll: vi.fn() }));
vi.mock('$lib/comment-write.remote', () => mocks);
vi.mock('$app/navigation', () => mocks);
const viewerDid = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const reviewUri = `at://${viewerDid}/social.popfeed.feed.review/test` as const;
const rootUri = `at://${viewerDid}/social.popfeed.feed.comment/root`;
const parent = {
	uri: `at://${viewerDid}/social.popfeed.feed.comment/parent`,
	parentUri: rootUri,
	rootUri,
	author: { did: viewerDid, handle: 'test.example' },
	text: 'Original comment',
	createdAt: '2026-12-01T00:00:00.000Z'
};

beforeEach(() => {
	vi.resetAllMocks();
	mocks.createReviewComment.mockResolvedValue({
		...parent,
		uri: rootUri,
		text: 'Good film',
		parentUri: reviewUri,
		rootUri: null
	});
});

it('keeps failed Watch comments for retry and clears only after success', async () => {
	const onCreated = vi.fn();
	render(CommentComposer, { reviewUri, viewerDid, onCreated });
	const box = page.getByRole('textbox');
	const button = page.getByRole('button', { name: 'Comment' });
	await expect.element(button).toBeDisabled();
	mocks.createReviewComment.mockRejectedValueOnce(new Error('Try later'));
	await box.fill('Good film');
	await button.click();
	await expect.element(page.getByRole('alert')).toHaveTextContent('Try later');
	await expect.element(box).toHaveTextContent('Good film');
	expect(onCreated).not.toHaveBeenCalled();
	await button.click();
	await expect.poll(() => onCreated.mock.calls.length).toBe(1);
	expect(mocks.createReviewComment).toHaveBeenLastCalledWith({ reviewUri, text: 'Good film' });
	await expect.element(button).toBeDisabled();
	expect(mocks.invalidateAll).toHaveBeenCalledOnce();
});

it('uses the Watch text limit and preserves the parent and root on a nested reply', async () => {
	render(CommentComposer, {
		reviewUri,
		viewerDid,
		parent,
		onCreated: vi.fn(),
		onCancel: vi.fn(),
		autofocus: true
	});
	const box = page.getByRole('textbox');
	await expect.element(box).toHaveFocus();
	await box.fill('a'.repeat(1001));
	await expect.element(page.getByRole('button', { name: 'Reply', exact: true })).toBeDisabled();
	await box.fill('a'.repeat(1000));
	await userEvent.keyboard('{Control>}{Enter}{/Control}');
	await expect.poll(() => mocks.createReviewComment.mock.calls.length).toBe(1);
	expect(mocks.createReviewComment).toHaveBeenCalledWith({
		reviewUri,
		parentUri: parent.uri,
		rootUri,
		text: 'a'.repeat(1000)
	});
});
