import { invert } from '@n8n/utils/invert';

function isValid<T extends Record<number | string | symbol, unknown>>(
	value: number | string | symbol,
	constant: T,
): value is keyof T {
	return Object.keys(constant).includes(value.toString());
}

export type PeriodUnit = keyof typeof PeriodUnitToNumber;

export type PeriodUnitNumber = (typeof PeriodUnitToNumber)[PeriodUnit];
// Periods
export const PeriodUnitToNumber = {
	hour: 0,
	day: 1,
	week: 2,
} as const;

export const NumberToPeriodUnit = invert(PeriodUnitToNumber);

export function isValidPeriodNumber(value: number) {
	return isValid(value, NumberToPeriodUnit);
}

// Types
export const TypeToNumber = {
	time_saved_min: 0,
	runtime_ms: 1,
	success: 2,
	failure: 3,
	billable: 4,
} as const;

export type TypeUnit = keyof typeof TypeToNumber;

export type TypeUnitNumber = (typeof TypeToNumber)[TypeUnit];
export const NumberToType = invert(TypeToNumber);

export type ByTimeInsightType = Exclude<TypeUnit, 'billable'>;

export function isValidTypeNumber(value: number) {
	return isValid(value, NumberToType);
}

/** Keep the historical per-run limit for both Insights writers. */
export function clampRuntimeMs(runtimeMs: number) {
	return Math.min(Math.max(runtimeMs, 0), 2 ** 31 - 1);
}

/** Keep metadata and hourly values below the bind limit of both databases. */
export function* foldBatches<T>(rows: readonly T[]) {
	const batchSize = 1000;
	for (let start = 0; start < rows.length; start += batchSize) {
		yield rows.slice(start, start + batchSize);
	}
}

export type HourlyDelta = {
	metaId: number;
	periodStart: Date;
	type: TypeUnit;
	value: bigint;
};
