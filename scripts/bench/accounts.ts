/** Synthetic benchmark accounts; `did:plc:bench…` so they are easy to remove. */
export const BENCH_PREFIX = 'did:plc:bench';
export const HEAVY_COUNT = 5;
export const LIGHT_COUNT = 2_000;
export const FOLLOW_COUNT = 2_500;
export const heavyDid = (i: number) => `${BENCH_PREFIX}heavy${String(i).padStart(4, '0')}`;
export const lightDid = (i: number) => `${BENCH_PREFIX}light${String(i).padStart(5, '0')}`;
export const VIEWER = `${BENCH_PREFIX}viewer`;

/** The DIDs the benchmark viewer follows: everyone seeded plus accounts with no data. */
export function viewerFollows() {
	return [
		...Array.from({ length: HEAVY_COUNT }, (_, i) => heavyDid(i)),
		...Array.from({ length: LIGHT_COUNT }, (_, i) => lightDid(i)),
		...Array.from(
			{ length: Math.max(0, FOLLOW_COUNT - HEAVY_COUNT - LIGHT_COUNT) },
			(_, i) => `${BENCH_PREFIX}none${i}`
		)
	];
}
