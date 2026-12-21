export const DURATION_BUCKETS_SECONDS = [
	0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600,
];

export const EXECUTION_DURATION_BUCKETS_SECONDS = [...DURATION_BUCKETS_SECONDS, 2400];

/** Reaches a day: a coalesced in-memory fire lags by at least one cadence, and system tasks run up to daily. */
export const LAG_BUCKETS_SECONDS = [
	0.01, 0.1, 1, 5, 10, 30, 60, 300, 600, 1800, 3600, 21600, 86400,
];

export const SIZE_BUCKETS_BYTES = [
	1_024, // 1 KiB
	10_240, // 10 KiB
	102_400, // 100 KiB
	1_048_576, // 1 MiB
	10_485_760, // 10 MiB
	52_428_800, // 50 MiB
	104_857_600, // 100 MiB
	524_288_000, // 500 MiB
	1_073_741_824, // 1 GiB
];

/**
 * Converts a query result to a gauge value. An unavailable result becomes `NaN`,
 * which Prometheus reads as an unknown value.
 */
export function toGaugeValue<T>(value: T | undefined, select: (value: T) => number): number {
	return value === undefined ? NaN : select(value);
}
