import type { MediaSummary } from './types';

export const reviewDialog: {
	open: boolean;
	item: MediaSummary | undefined;
	/** The review or watched entry being edited; unset to log a new watch. */
	entryUri: string | undefined;
	show: (item: MediaSummary, options?: { entryUri?: string }) => void;
	hide: () => void;
} = $state({
	open: false,
	item: undefined,
	entryUri: undefined,

	show: (item, options) => {
		reviewDialog.item = item;
		reviewDialog.entryUri = options?.entryUri;
		reviewDialog.open = true;
	},

	hide: () => {
		reviewDialog.open = false;
	}
});
