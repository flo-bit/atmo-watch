const encoder = new TextEncoder();
const segmenter =
	typeof Intl !== 'undefined' && 'Segmenter' in Intl
		? new Intl.Segmenter('en', { granularity: 'grapheme' })
		: undefined;

function graphemes(text: string) {
	return segmenter ? Array.from(segmenter.segment(text), (part) => part.segment) : [...text];
}

/**
 * `text` cut to at most `maxBytes` of UTF-8 (how lexicon `maxLength` counts),
 * without splitting a character or emoji.
 */
export function truncateBytes(text: string, maxBytes: number) {
	if (encoder.encode(text).length <= maxBytes) return text;
	let result = '';
	let size = 0;
	for (const part of graphemes(text)) {
		size += encoder.encode(part).length;
		if (size > maxBytes) break;
		result += part;
	}
	return result;
}

/** How list names are compared: trimmed, case-insensitive. */
export function sameName(left: string, right: string) {
	return normalizeName(left) === normalizeName(right);
}

export function normalizeName(name: string) {
	return name.trim().toLocaleLowerCase('en-US');
}
