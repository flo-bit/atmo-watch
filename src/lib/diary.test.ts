import { describe, expect, it } from 'vitest';
import { REVIEW_MAX_LENGTH, reviewTextLimit } from './diary';

describe('reviewTextLimit', () => {
	it('allows 10,000 characters for new reviews', () => {
		expect(REVIEW_MAX_LENGTH).toBe(10_000);
		expect(reviewTextLimit()).toBe(10_000);
		expect(reviewTextLimit('short')).toBe(10_000);
	});

	it('keeps a longer existing review editable, up to the record limit', () => {
		expect(reviewTextLimit('x'.repeat(10_000))).toBe(10_000);
		expect(reviewTextLimit('x'.repeat(12_000))).toBe(100_000);
	});
});
