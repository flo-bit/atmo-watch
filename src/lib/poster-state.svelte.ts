import { SvelteMap } from 'svelte/reactivity';
import {
	type MediaIdentity,
	mediaKey,
	type MediaSummary,
	posterUrl
} from '@atmo-dev/kit/watch-data';
import type { PosterState } from '$lib/types';
import { checkUnauthorized, viewerError } from '$lib/viewer';

export type { PosterState };
export type PosterToggle = 'watched' | 'liked' | 'watchlisted';

/** Most titles in one lookup; matches the server's cap. */
const BATCH_SIZE = 100;
/** Posters scrolled into view within this window share one request. */
const BATCH_DELAY = 60;
const MESSAGE_TIME = 5000;

export const DIARY_HINT = 'This has diary entries. Delete them first.';

function mediaInput(item: MediaSummary) {
	const imageUrl = posterUrl(item.poster, 'w500');
	return {
		creativeWorkType: item.creativeWorkType,
		tmdbId: item.tmdbId,
		title: item.title,
		...(imageUrl?.startsWith('https://image.tmdb.org/t/p/') ? { posterUrl: imageUrl } : {})
	};
}

// Loaded on first use, so posters for signed-out visitors don't pull in the commands.
async function write(
	expectedDid: string,
	toggle: PosterToggle,
	media: ReturnType<typeof mediaInput>,
	on: boolean,
	expected: PosterState['watchlistTargets']
) {
	const { setLikedStatus, setWatchedStatus, setWatchlistStatus } =
		await import('$lib/list-write.remote');
	if (toggle === 'watched') return setWatchedStatus({ expectedDid, media, watched: on });
	if (toggle === 'liked') return setLikedStatus({ expectedDid, media, liked: on });
	return setWatchlistStatus({ expectedDid, media, selected: on, expected: expected ?? [] });
}

/**
 * The signed-in viewer's watched/liked/watchlist state for posters, keyed by
 * `mediaKey`. Browser only: the viewer is set from the layout after
 * hydration, so nothing here is shared between server requests.
 */
class PosterStates {
	/** The signed-in viewer; posters show no actions without one. */
	did = $state<string | null>(null);
	#states = new SvelteMap<string, PosterState>();
	#pending = new SvelteMap<string, PosterToggle[]>();
	#messages = new SvelteMap<string, string>();
	#failed = new SvelteMap<string, true>();
	#queued = new Map<string, MediaIdentity>();
	#inFlight = new Set<string>();
	#timer: ReturnType<typeof setTimeout> | undefined;
	#observer: IntersectionObserver | undefined;
	#observed = new Map<Element, MediaIdentity>();
	#messageTimers = new Map<string, ReturnType<typeof setTimeout>>();

	setViewer(did: string | null) {
		if (did === this.did) return;
		this.did = did;
		this.#states.clear();
		this.#pending.clear();
		for (const timer of this.#messageTimers.values()) clearTimeout(timer);
		this.#messageTimers.clear();
		this.#messages.clear();
		this.#failed.clear();
		this.#queued.clear();
		this.#inFlight.clear();
	}

	get(media: MediaIdentity) {
		return this.#states.get(mediaKey(media));
	}

	failed(media: MediaIdentity) {
		return this.#failed.has(mediaKey(media));
	}

	pending(media: MediaIdentity, toggle: PosterToggle) {
		return this.#pending.get(mediaKey(media))?.includes(toggle) ?? false;
	}

	message(media: MediaIdentity) {
		return this.#messages.get(mediaKey(media)) ?? '';
	}

	/** Asks for a poster's state; posters asked for close together load in one request. */
	want(media: MediaIdentity) {
		const key = mediaKey(media);
		if (!this.did || this.#states.has(key) || this.#inFlight.has(key)) return;
		this.#queued.set(key, { creativeWorkType: media.creativeWorkType, tmdbId: media.tmdbId });
		if (!this.#timer) this.#timer = setTimeout(() => void this.#flush(), BATCH_DELAY);
	}

	/** Loads again, e.g. after a log changed the title's diary. */
	reload(media: MediaIdentity) {
		const key = mediaKey(media);
		if (!this.#states.has(key) && !this.#failed.has(key)) return;
		this.#states.delete(key);
		this.#failed.delete(key);
		this.want(media);
	}

	/** Asks for the state once `element` scrolls near the viewport. */
	observe(element: Element, media: MediaIdentity) {
		if (typeof IntersectionObserver === 'undefined') {
			this.want(media);
			return () => {};
		}
		this.#observer ??= new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					if (!entry.isIntersecting) continue;
					const target = this.#observed.get(entry.target);
					this.#observer?.unobserve(entry.target);
					this.#observed.delete(entry.target);
					if (target) this.want(target);
				}
			},
			{ rootMargin: '200px' }
		);
		this.#observed.set(element, media);
		this.#observer.observe(element);
		return () => {
			this.#observer?.unobserve(element);
			this.#observed.delete(element);
		};
	}

	/** Takes the state shown elsewhere (the title page's panel). */
	set(media: MediaIdentity, state: PosterState) {
		const key = mediaKey(media);
		this.#states.set(key, {
			watched: state.watched,
			liked: state.liked,
			watchlisted: state.watchlisted,
			watchlistTargets: state.watchlistTargets,
			diaryEntries: state.diaryEntries
		});
		this.#failed.delete(key);
	}

	async #flush() {
		this.#timer = undefined;
		const did = this.did;
		const batch = [...this.#queued].slice(0, BATCH_SIZE);
		for (const [key] of batch) {
			this.#queued.delete(key);
			this.#inFlight.add(key);
		}
		if (this.#queued.size) this.#timer = setTimeout(() => void this.#flush(), 0);
		if (!did || batch.length === 0) return;

		try {
			const { loadPosterStatesFor } = await import('$lib/poster-state.remote');
			const states = await loadPosterStatesFor(batch.map(([, media]) => media));
			if (did !== this.did) return;
			for (const [key] of batch) {
				// A toggle made while loading wins over the loaded state.
				if (!this.#states.has(key) && states[key]) this.#states.set(key, states[key]);
			}
		} catch (cause) {
			if (did !== this.did) return;
			checkUnauthorized(cause);
			for (const [key] of batch) this.#failed.set(key, true);
		} finally {
			for (const [key] of batch) this.#inFlight.delete(key);
		}
	}

	#say(key: string, message: string) {
		clearTimeout(this.#messageTimers.get(key));
		if (!message) {
			this.#messages.delete(key);
			return;
		}
		this.#messages.set(key, message);
		this.#messageTimers.set(
			key,
			setTimeout(() => this.#messages.delete(key), MESSAGE_TIME)
		);
	}

	/** Flips one toggle at once and saves it; reverts and explains when saving fails. */
	async toggle(item: MediaSummary, toggle: PosterToggle) {
		const key = mediaKey(item);
		const state = this.#states.get(key);
		const pending = this.#pending.get(key) ?? [];
		if (!this.did || !state || pending.includes(toggle)) return;

		const previous = state[toggle];
		const next = !previous;
		if (toggle === 'watched' && !next && state.diaryEntries > 0) {
			this.#say(key, DIARY_HINT);
			return;
		}

		this.#say(key, '');
		this.#states.set(key, { ...state, [toggle]: next });
		this.#pending.set(key, [...pending, toggle]);
		const did = this.did;
		try {
			const result = await write(did, toggle, mediaInput(item), next, state.watchlistTargets);
			const current = this.#states.get(key);
			if (did === this.did && current && result && 'targets' in result)
				this.#states.set(key, { ...current, watchlistTargets: result.targets });
		} catch (cause) {
			if (did !== this.did) return;
			const current = this.#states.get(key);
			if (current) this.#states.set(key, { ...current, [toggle]: previous });
			this.#say(key, viewerError(cause, 'Could not save. Try again.'));
			if (toggle === 'watchlisted') {
				try {
					const { loadMediaListState } = await import('$lib/list-write.remote');
					const fresh = await loadMediaListState({
						creativeWorkType: item.creativeWorkType,
						tmdbId: item.tmdbId,
						authoritative: true
					});
					if (did === this.did) this.set(item, fresh);
				} catch {
					if (did === this.did) {
						this.#states.delete(key);
						this.#failed.set(key, true);
					}
				}
			}
		} finally {
			const remaining = (this.#pending.get(key) ?? []).filter((entry) => entry !== toggle);
			if (remaining.length) this.#pending.set(key, remaining);
			else this.#pending.delete(key);
		}
	}
}

export const posterStates = new PosterStates();

/** The long-press (and "more") sheet for one poster; one for the whole app. */
export const posterSheet: {
	open: boolean;
	item: MediaSummary | undefined;
	show: (item: MediaSummary) => void;
	hide: () => void;
} = $state({
	open: false,
	item: undefined,
	show: (item) => {
		posterSheet.item = item;
		posterSheet.open = true;
	},
	hide: () => {
		posterSheet.open = false;
	}
});
