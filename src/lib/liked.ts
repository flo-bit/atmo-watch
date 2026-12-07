/**
 * Liked films. A popfeed like can't point at a film, so a liked film is an
 * item in an unordered list with `listType: "liked"`.
 */
export const LIKED_LIST_TYPE = 'liked';
export const LIKED_LIST_NAME = 'Liked';

export function isLikedList(list: { listType?: unknown }) {
	return list.listType === LIKED_LIST_TYPE;
}
