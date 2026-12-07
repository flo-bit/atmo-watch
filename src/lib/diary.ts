/** Watched dates are calendar days (`YYYY-MM-DD`). A log stores them as the
 * review's `createdAt`; without a known time we use 12:00 UTC on that day. */
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isCalendarDate(value: string) {
	if (!CALENDAR_DATE.test(value)) return false;
	const date = new Date(`${value}T00:00:00.000Z`);
	return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Today in the browser's time zone, for the date input's default and max. */
export function localToday(now = new Date()) {
	const offset = now.getTimezoneOffset() * 60_000;
	return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

/** The latest calendar day that is "today" anywhere on Earth (UTC+14). */
export function latestAllowedWatchedDate(now = Date.now()) {
	return new Date(now + 14 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function isAllowedWatchedDate(value: string, now = Date.now()) {
	return isCalendarDate(value) && value >= '1870-01-01' && value <= latestAllowedWatchedDate(now);
}

/**
 * `createdAt` for a log watched on `date`. Logged on the current UTC day, it
 * uses the real time, so several logs that day stay in order. Any other day
 * uses 12:00 UTC, which is the same calendar day in nearly every time zone.
 */
export function watchedDateToCreatedAt(date: string, now = Date.now()) {
	const current = new Date(now).toISOString();
	return current.slice(0, 10) === date ? current : `${date}T12:00:00.000Z`;
}

/** The calendar day a log's `createdAt` belongs to (UTC). */
export function createdAtToWatchedDate(value: string | null | undefined) {
	if (!value) return null;
	const time = Date.parse(value);
	if (Number.isNaN(time)) return null;
	return new Date(time).toISOString().slice(0, 10);
}

export function isSameWatchedDay(left: string | null | undefined, right: string) {
	return createdAtToWatchedDate(left) === right;
}

type LogLike = {
	uri: string;
	createdAt: string;
	rating: number;
	media: { creativeWorkType: string; tmdbId: number };
};

/**
 * A person's current rating per title: the rated entry with the latest
 * `createdAt`. Text-only entries (rating 0) never replace a rating.
 */
export function latestRatedPerMedia<T extends LogLike>(entries: T[]) {
	const latest = new Map<string, T>();
	for (const entry of entries) {
		if (!(entry.rating >= 1 && entry.rating <= 10)) continue;
		const key = `${entry.media.creativeWorkType}:${entry.media.tmdbId}`;
		const current = latest.get(key);
		const difference = current
			? Date.parse(entry.createdAt) - Date.parse(current.createdAt)
			: Number.POSITIVE_INFINITY;
		// Same time: the later record key (TIDs grow over time) wins.
		if (difference > 0 || (difference === 0 && entry.uri > current!.uri)) {
			latest.set(key, entry);
		}
	}
	return [...latest.values()];
}

export type DiaryMonth<T> = { key: string; label: string; entries: T[] };

const MONTH_FORMATTER = new Intl.DateTimeFormat('en', {
	month: 'long',
	year: 'numeric',
	timeZone: 'UTC'
});

/** Groups entries that are already sorted newest first by `watchedDate`'s month. */
export function groupByMonth<T extends { watchedDate: string }>(entries: T[]): DiaryMonth<T>[] {
	const months: DiaryMonth<T>[] = [];
	for (const entry of entries) {
		const key = entry.watchedDate.slice(0, 7);
		let month = months.at(-1);
		if (month?.key !== key) {
			month = {
				key,
				label: MONTH_FORMATTER.format(new Date(`${key}-01T00:00:00.000Z`)),
				entries: []
			};
			months.push(month);
		}
		month.entries.push(entry);
	}
	return months;
}

export function dayOfMonth(watchedDate: string) {
	return Number(watchedDate.slice(8, 10));
}

/** Longest review the log dialog accepts. */
export const REVIEW_MAX_LENGTH = 10_000;
/** The review lexicon's limit (bytes); imported Letterboxd reviews can be this long. */
export const REVIEW_MAX_BYTES = 100_000;

/**
 * Review length limit for a log. An existing review that is already longer
 * (e.g. imported) stays editable up to the record's own limit.
 */
export function reviewTextLimit(existingText?: string | null) {
	return (existingText?.length ?? 0) > REVIEW_MAX_LENGTH ? REVIEW_MAX_BYTES : REVIEW_MAX_LENGTH;
}
