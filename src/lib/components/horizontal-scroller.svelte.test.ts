import { createRawSnippet } from 'svelte';
import { page } from 'vitest/browser';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import HorizontalScroller from './HorizontalScroller.svelte';
import '../../routes/layout.css';

const posters = createRawSnippet(() => ({
	render: () =>
		`<div style="display:flex;gap:12px">${'<div style="width:120px;height:180px;flex:none;background:#333"></div>'.repeat(20)}</div>`
}));

let wrapper: HTMLElement;

beforeEach(async () => {
	await page.viewport(1280, 720);
	wrapper = document.body.appendChild(document.createElement('div'));
	wrapper.innerHTML =
		'<div style="height:2000px"></div><div></div><div style="height:2000px"></div>';
});

afterEach(() => {
	wrapper.remove();
	window.scrollTo(0, 0);
});

async function setup() {
	render(HorizontalScroller, {
		target: wrapper.children[1] as HTMLElement,
		props: { label: 'Row', children: posters }
	});
	const row = page.getByLabelText('Row');
	const element = row.element() as HTMLElement;
	element.scrollIntoView({ block: 'center', behavior: 'instant' });
	await expect.poll(() => element.scrollWidth > element.clientWidth).toBe(true);
	return { row, element, startY: window.scrollY };
}

it('scrolls the page for a vertical wheel over the row', async () => {
	const { row, element, startY } = await setup();
	await row.wheel({ delta: { y: 200 }, times: 2 });
	await expect.poll(() => window.scrollY).toBeGreaterThan(startY + 100);
	expect(element.scrollLeft).toBe(0);
});

it('scrolls the page for a trackpad swipe that starts slightly sideways', async () => {
	const { row, element, startY } = await setup();
	await row.wheel({ delta: { x: 6, y: 4 } });
	for (let i = 0; i < 4; i++) await row.wheel({ delta: { x: 1, y: 50 } });
	await expect.poll(() => window.scrollY).toBeGreaterThan(startY + 150);
	expect(element.scrollLeft).toBeLessThan(20);
});

it('scrolls the row, not the page, for a horizontal swipe', async () => {
	const { row, element, startY } = await setup();
	await row.wheel({ delta: { x: 6, y: 1 } });
	for (let i = 0; i < 4; i++) await row.wheel({ delta: { x: 50, y: 3 } });
	await expect.poll(() => element.scrollLeft).toBeGreaterThan(150);
	expect(window.scrollY).toBe(startY);
});

it('leaves shift+wheel to the browser', async () => {
	const { row } = await setup();
	const wheel = new WheelEvent('wheel', { deltaY: 100, shiftKey: true, cancelable: true });
	(row.element() as HTMLElement).dispatchEvent(wheel);
	expect(wheel.defaultPrevented).toBe(false);
});
