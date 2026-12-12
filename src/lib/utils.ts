export function errorMessage(cause: unknown, fallback: string) {
	if (cause && typeof cause === 'object' && 'body' in cause) {
		const body = (cause as { body?: { message?: unknown } }).body;
		if (typeof body?.message === 'string') return body.message;
	}
	return cause instanceof Error ? cause.message : fallback;
}

export function cn(...classes: Array<string | false | null | undefined>) {
	return classes.filter(Boolean).join(' ');
}
