import { Time } from '@n8n/constants';

const day = Time.days.toMilliseconds;
export const intervals = { hour: Time.hours.toMilliseconds, day, week: 7 * day };
export const windows = { '24h': day, '7d': 7 * day, '30d': 30 * day };
export const defaultBucket = (window?: keyof typeof windows) => (window === '24h' ? 'hour' : 'day');
export const iso = (time: number) => new Date(time).toISOString();

export function latencyStats(rows: { latencyMs: number | null }[]) {
	const durations = rows.flatMap((row) => row.latencyMs ?? []).sort((a, b) => a - b);
	const percentile = (p: number) => durations.at(Math.ceil(p * durations.length) - 1) ?? null;
	return {
		latencySamples: durations.length,
		avgLatencyMs: durations.length ? durations.reduce((a, b) => a + b) / durations.length : null,
		p50LatencyMs: percentile(0.5),
		p95LatencyMs: percentile(0.95),
	};
}

export function difference(value: number | null, previous: number | null) {
	return value === null || previous === null ? null : value - previous;
}

type Totals = Record<string, number | null>;

type Period = { totals: Totals; partial?: boolean };

export function comparePeriods(current: Period, previous?: Period) {
	if (!previous) return {};
	if (current.partial || previous.partial) return { delta: null, relativeChange: null };
	const delta: Totals = {};
	const relativeChange: Totals = {};
	for (const [key, value] of Object.entries(current.totals)) {
		const baseline = previous.totals[key];
		const change = difference(value, baseline);
		delta[key] = change;
		relativeChange[key] = baseline && change !== null ? change / baseline : null;
	}
	return { delta, relativeChange };
}

export function groupBy<Row, Key>(rows: Row[], key: (row: Row) => Key) {
	const groups = new Map<Key, Row[]>();
	for (const row of rows) {
		const id = key(row);
		const group = groups.get(id);
		if (group) group.push(row);
		else groups.set(id, [row]);
	}
	return groups;
}

export function bucketRows<Row extends { time: number }>(
	rows: Row[],
	start: number,
	step: number,
	buckets: number,
) {
	const bins = groupBy(rows, (row) => Math.floor((row.time - start) / step));
	return Array.from({ length: buckets }, (_, i) => ({
		from: start + i * step,
		rows: bins.get(i) ?? [],
	}));
}
