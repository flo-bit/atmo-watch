import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import SkyCard from './SkyCard.svelte';
import { fixture } from './fixture';
import '../../../routes/layout.css';

it('keeps the original video/image controls and real facets beside a single compact link', async () => {
	const review = fixture();
	const uri = 'https://letterboxd.com/user/film/fjord-2026/';
	const token = 'letterboxd.com/user/film/...';
	const text = `Loved it 🎥\n\n${token}\n\n#Fjord and my review`;
	function index(word: string) {
		const byteStart = new TextEncoder().encode(text.slice(0, text.indexOf(word))).length;
		return { byteStart, byteEnd: byteStart + word.length };
	}
	review.post.text = text;
	review.post.facets = [
		{ index: index(token), features: [{ $type: 'app.bsky.richtext.facet#link', uri }] },
		{ index: index('#Fjord'), features: [{ $type: 'app.bsky.richtext.facet#tag', tag: 'Fjord' }] },
		{
			index: index('my review'),
			features: [{ $type: 'app.bsky.richtext.facet#link', uri: 'https://example.org/review' }]
		}
	];
	review.post.embeds = [
		{ type: 'external', uri, title: 'A review of Fjord' },
		{ type: 'images', images: [{ src: '/favicon.svg', alt: 'Poster', width: 320, height: 900 }] }
	];
	const { rerender } = render(SkyCard, { review, movie: true });
	const link = page.getByRole('link', { name: /Letterboxd.*A review/ });
	await expect.element(link).toHaveAttribute('href', uri);
	expect(link.element().getBoundingClientRect().height).toBe(60);
	expect(document.body.textContent).not.toContain(token);
	await expect
		.element(page.getByRole('link', { name: 'my review' }))
		.toHaveAttribute('href', 'https://example.org/review');
	await expect
		.element(page.getByRole('link', { name: '#Fjord' }))
		.toHaveAttribute('href', 'https://bsky.app/hashtag/Fjord');
	const image = page.getByRole('button', { name: 'Poster' });
	await expect.element(image).toBeVisible();
	expect(image.element().getBoundingClientRect().height).toBeLessThanOrEqual(192);
	await rerender({ full: true });
	await expect.element(page.getByRole('link', { name: token })).toHaveAttribute('href', uri);
	expect(document.querySelectorAll(`a[href="${uri}"]`)).toHaveLength(2);
	expect(image.element().getBoundingClientRect().height).toBeGreaterThan(192);
});
