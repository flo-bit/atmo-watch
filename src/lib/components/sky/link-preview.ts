import { safeHttpUrl, type PostData } from '@atmo-dev/kit';
import { parsePlainText } from '@atmo-dev/kit/richtext';

function isLetterboxd(url: URL) {
	return ['boxd.it', 'letterboxd.com', 'www.letterboxd.com'].includes(url.hostname);
}

// Use the same validated UTF-8 ranges as Kit's full PostContent. Never infer
// a destination from a display label, a quote, or a link in the description.
function letterboxdFacet(post: PostData) {
	if (!post.facets?.length) return;
	const [paragraph] = parsePlainText(post.text, { facets: post.facets }).children;
	if (paragraph.type !== 'paragraph') return;
	for (const node of paragraph.children) {
		if (node.type !== 'link') continue;
		const href = safeHttpUrl(node.url);
		if (href && isLetterboxd(new URL(href))) return href;
	}
}

function thumbnail(image?: string) {
	const href = safeHttpUrl(image);
	if (!href) return;
	const url = new URL(href);
	if (url.origin === 'https://cdn.bsky.app' && url.pathname.startsWith('/img/feed_thumbnail/'))
		return href;
}

// Remove a duplicate bare URL, not a linked phrase. Facet offsets are UTF-8
// bytes, so removing a URL before a hashtag must also move the hashtag.
function excerpt({ text, facets }: PostData, href: string) {
	const target = href.replace(/^https?:\/\//, '');
	for (const match of text.matchAll(/\S+/gu)) {
		const label = match[0].replace(/^https?:\/\//i, '');
		const prefix = label.replace(/(?:…|\.\.\.)$/, '');
		if (
			!prefix.includes('.') ||
			!(
				label === target ||
				`${label}/` === target ||
				(prefix !== label && target.startsWith(prefix))
			)
		)
			continue;
		const start = match.index;
		const end = start + match[0].length;
		const before = text.slice(0, start);
		const after = text.slice(end);
		const encoder = new TextEncoder();
		const byteStart = encoder.encode(before).length;
		const byteEnd = byteStart + encoder.encode(match[0]).length;
		const ranges = Array.isArray(facets) ? facets.filter((f) => f?.index) : [];
		const overlap = ranges.filter(
			(f) => f.index.byteStart < byteEnd && f.index.byteEnd > byteStart
		);
		if (
			overlap.some(
				(f) =>
					f.index.byteStart !== byteStart ||
					f.index.byteEnd !== byteEnd ||
					!Array.isArray(f.features) ||
					!f.features.some(
						(feature) =>
							feature?.$type === 'app.bsky.richtext.facet#link' && safeHttpUrl(feature.uri) === href
					)
			)
		)
			continue;
		const left = before.trimEnd();
		const right = after.trimStart();
		const body =
			left && right
				? `${left}${before.slice(left.length).includes('\n') || after.slice(0, after.length - right.length).includes('\n') ? '\n\n' : ' '}${right}`
				: left || right;
		const removed = encoder.encode(text).length - encoder.encode(body).length;
		return {
			text: body,
			facets: ranges
				.filter((f) => !overlap.includes(f))
				.map((f) =>
					f.index.byteStart >= byteEnd
						? {
								...f,
								index: {
									byteStart: f.index.byteStart - removed,
									byteEnd: f.index.byteEnd - removed
								}
							}
						: f
				)
		};
	}
	return { text, facets };
}

export function linkPreview(post: PostData) {
	const external = post.embeds?.find((embed) => embed.type === 'external');
	const href = external ? safeHttpUrl(external.uri) : letterboxdFacet(post);
	if (!href) return;
	const url = new URL(href);
	const host = isLetterboxd(url) ? 'Letterboxd' : url.host.replace(/^www\./, '');
	const title = typeof external?.title === 'string' ? external.title.trim() : '';
	return {
		href,
		host,
		title: title && title !== host && title !== href ? title : undefined,
		image: thumbnail(external?.image),
		external,
		...excerpt(post, href)
	};
}
