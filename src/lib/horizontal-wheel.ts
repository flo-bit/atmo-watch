import type { Attachment } from 'svelte/attachments';

/** Wheel events further apart than this start a new gesture. Trackpads send one every ~16 ms. */
const GESTURE_GAP_MS = 200;

/**
 * Keeps vertical wheel and trackpad gestures over a horizontal scroller moving the page.
 *
 * Browsers latch a whole wheel gesture to the first scroller that can take its first delta.
 * A trackpad swipe that starts slightly sideways over a row latches to the row, and its
 * vertical deltas are then lost. Gestures that start vertical are left to the browser;
 * otherwise vertical-dominant deltas are passed to the nearest vertical scroller.
 * Horizontal deltas, shift+wheel, pinch-zoom and touch keep their native behavior.
 */
export const horizontalWheel: Attachment<HTMLElement> = (node) => {
	let lastWheel = -Infinity;
	let verticalGesture = false;

	function onWheel(event: WheelEvent) {
		if (event.ctrlKey || event.shiftKey) return;

		const vertical = Math.abs(event.deltaY) > Math.abs(event.deltaX);
		if (event.timeStamp - lastWheel > GESTURE_GAP_MS) verticalGesture = vertical;
		lastWheel = event.timeStamp;

		if (!vertical || verticalGesture || node.scrollWidth <= node.clientWidth) return;

		const target = verticalScroller(node.parentElement, event.deltaY);
		event.preventDefault();
		target.scrollBy({ top: pixels(event, event.deltaY, target), behavior: 'instant' });
	}

	node.addEventListener('wheel', onWheel, { passive: false });
	return () => node.removeEventListener('wheel', onWheel);
};

function pixels(event: WheelEvent, delta: number, target: Element) {
	if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) return delta * 16;
	if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) return delta * target.clientHeight;
	return delta;
}

/** The nearest ancestor that can still scroll in the delta's direction, else the page. */
function verticalScroller(start: HTMLElement | null, deltaY: number): Element {
	for (let element = start; element && element !== document.body; element = element.parentElement) {
		const { overflowY } = getComputedStyle(element);
		if (overflowY !== 'auto' && overflowY !== 'scroll') continue;
		const max = element.scrollHeight - element.clientHeight;
		if (max <= 0) continue;
		if (deltaY < 0 ? element.scrollTop > 0 : element.scrollTop < max - 1) return element;
	}
	return document.scrollingElement ?? document.documentElement;
}
