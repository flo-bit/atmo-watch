import type { MediaSummary } from '@atmo-dev/kit/watch-data';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import PosterCards from '$lib/testing/PosterCards.svelte';

const item: MediaSummary = {
	tmdbId: 123,
	creativeWorkType: 'movie',
	title: 'Example',
	poster: null
};

describe('selective catalog link hints', () => {
	it.each([true, false])(
		'marks both card layouts nofollow when requested (showTitle=%s)',
		(showTitle) => {
			const { body } = render(PosterCards, { props: { item, showTitle, nofollow: true } });
			expect(body).toContain('rel="nofollow"');
			expect(body).toContain('href="/movie/123-example"');
		}
	);

	it('does not mark community/discovery cards nofollow by default', () => {
		const { body } = render(PosterCards, { props: { item } });
		expect(body).not.toContain('nofollow');
	});

	it('keeps the title link in the same tab', () => {
		const { body } = render(PosterCards, { props: { item } });
		expect(body).toContain('href="/movie/123-example"');
		expect(body).not.toContain('target=');
		expect(body).not.toContain('noopener');
	});

	it('propagates nofollow through recommendation/filmography grids only when requested', () => {
		const nofollow = render(PosterCards, { props: { items: [item], nofollow: true } }).body;
		const normal = render(PosterCards, { props: { items: [item] } }).body;
		expect(nofollow).toContain('rel="nofollow"');
		expect(normal).not.toContain('nofollow');
	});
});
