import type { MediaSummary } from '@atmo-dev/kit/watch-data';

export const reviewDialog: {
	open: boolean;
	item: MediaSummary | undefined;
	/** The review or watched entry being edited; unset to log a new watch. */
	entryUri: string | undefined;
	/** Starting rating for a new log, e.g. from the stars on the title page. */
	rating: number;
	show: (item: MediaSummary, options?: { entryUri?: string; rating?: number }) => void;
	hide: () => void;
} = $state({
	open: false,
	item: undefined,
	entryUri: undefined,
	rating: 0,

	show: (item, options) => {
		reviewDialog.item = item;
		reviewDialog.entryUri = options?.entryUri;
		reviewDialog.rating = options?.rating ?? 0;
		reviewDialog.open = true;
	},

	hide: () => {
		reviewDialog.open = false;
	}
});
