import { SvelteSet } from 'svelte/reactivity';

/** Native lazy loading can fetch a whole horizontal row (including images
 * 1,000+ px offscreen). Keep links and card geometry, but only give the
 * browser an image URL within about two cards of the scroller. Native lazy
 * loading still controls vertical distance. One observer per row. */
export function rowImages(initial = 4) {
	const loaded = new SvelteSet<number>();
	let observer: IntersectionObserver | undefined;
	const indices = new WeakMap<Element, number>();
	return {
		ready: (index: number) => index < initial || loaded.has(index),
		observe: (index: number) => (node: Element) => {
			if (index < initial) return;
			if (typeof IntersectionObserver === 'undefined') {
				loaded.add(index);
				return;
			}
			if (!observer || observer.root !== node.parentElement) {
				observer?.disconnect();
				observer = new IntersectionObserver(
					(entries, current) => {
						for (const entry of entries) {
							if (!entry.isIntersecting) continue;
							loaded.add(indices.get(entry.target)!);
							current.unobserve(entry.target);
						}
					},
					{ root: node.parentElement, rootMargin: '0px 240px' }
				);
			}
			indices.set(node, index);
			const current = observer;
			current.observe(node);
			return () => {
				current.unobserve(node);
				loaded.delete(index);
			};
		}
	};
}
