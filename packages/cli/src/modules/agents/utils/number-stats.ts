/** A loop, not `Math.max(...values)`, which fails on very large arrays. */
export function max(values: number[]): number {
	let result = 0;
	for (let index = 0; index < values.length; index++) {
		if (index === 0 || values[index] > result) result = values[index];
	}
	return result;
}

export function median(values: number[]): number {
	if (values.length === 0) return 0;

	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);

	return round(
		sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2,
	);
}

export function average(values: number[]): number {
	if (values.length === 0) return 0;

	return round(values.reduce((total, value) => total + value, 0) / values.length);
}

function round(value: number): number {
	return Math.round(value * 100) / 100;
}
