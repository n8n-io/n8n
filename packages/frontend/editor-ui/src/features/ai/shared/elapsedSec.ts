/** Whole seconds between two epoch times, at least 1. Undefined when a time is missing or the order is wrong. */
export function elapsedSec(
	startMs: number | undefined,
	endMs: number | undefined,
): number | undefined {
	if (startMs === undefined || endMs === undefined) return undefined;
	if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) return undefined;
	return Math.max(1, Math.round((endMs - startMs) / 1000));
}
