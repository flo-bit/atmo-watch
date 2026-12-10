import { getRequestEvent } from '$app/server';

/**
 * Server-Timing for the request in progress: what a page load waited for,
 * visible in the browser's network panel. Steps with the same name add up.
 * Work that finishes after the response started (streamed promises) is not
 * in the header; `timed` logs it instead when it is slow.
 */
type Step = { duration: number; count: number };
type Timings = { steps: Map<string, Step>; sent: boolean };

const requests = new WeakMap<object, Timings>();
/** Streamed work slower than this is logged, since the header has gone. */
const SLOW_STREAMED_MS = 1_000;

function current(): Timings | undefined {
	let locals: object;
	try {
		locals = getRequestEvent().locals;
	} catch {
		// Outside a request (tests, build): nothing to record.
		return undefined;
	}
	let timings = requests.get(locals);
	if (!timings) {
		timings = { steps: new Map(), sent: false };
		requests.set(locals, timings);
	}
	return timings;
}

export function recordTiming(name: string, duration: number) {
	const timings = current();
	if (!timings) return;
	if (timings.sent) {
		if (duration >= SLOW_STREAMED_MS) {
			console.log(`[timing] ${name} ${Math.round(duration)} ms (streamed)`);
		}
		return;
	}
	const step = timings.steps.get(name);
	if (step) {
		step.duration += duration;
		step.count += 1;
	} else {
		timings.steps.set(name, { duration, count: 1 });
	}
}

/** Runs `work` and records how long it took under `name`. */
export async function timed<T>(name: string, work: () => PromiseLike<T> | T): Promise<T> {
	const start = performance.now();
	try {
		return await work();
	} finally {
		recordTiming(name, performance.now() - start);
	}
}

function token(name: string) {
	return name.replace(/[^\w.-]/g, '_');
}

/** The header value for the steps so far; later steps are logged instead. */
export function serverTimingHeader(locals: object, total?: number) {
	const timings = requests.get(locals) ?? { steps: new Map(), sent: true };
	timings.sent = true;
	requests.set(locals, timings);
	const entries = [...timings.steps].map(
		([name, { duration, count }]) =>
			`${token(name)};dur=${duration.toFixed(1)}${count > 1 ? `;desc="x${count}"` : ''}`
	);
	if (total !== undefined) entries.push(`total;dur=${total.toFixed(1)}`);
	return entries.join(', ');
}

/**
 * Waits for the next task, so work started now (such as a streamed section's
 * queries) does not run before the response it belongs to has been sent.
 */
export function afterThisTask() {
	return new Promise<void>((resolve) => setTimeout(resolve, 0));
}
