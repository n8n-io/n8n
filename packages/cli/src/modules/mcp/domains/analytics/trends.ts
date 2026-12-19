import type { ExecutionEntity } from '@n8n/db';
import { isCompletedExecutionStatus } from 'n8n-workflow';

import type { Query } from './index';

type Period = {
	start: number;
	end: number;
	earliest: number;
	step: number;
	buckets: number;
	unit: NonNullable<Query['bucket']>;
};

function sample({ id, workflowId, status, mode, startedAt, stoppedAt }: ExecutionEntity) {
	// The repository filters on startedAt and excludes runs without a start time.
	const time = startedAt!.getTime();
	const latency = isCompletedExecutionStatus(status) && stoppedAt ? stoppedAt.getTime() - time : -1;
	return { executionId: id, workflowId, status, mode, time, latency };
}

type Run = ReturnType<typeof sample>;
const failed = (row: Run) => row.status === 'error' || row.status === 'crashed';
const iso = (time: number) => new Date(time).toISOString();

function statistics(rows: Run[]) {
	const successes = rows.filter((row) => row.status === 'success').length;
	const failures = rows.filter(failed).length;
	const completed = successes + failures;
	const durations = rows
		.map((row) => row.latency)
		.filter((ms) => ms >= 0)
		.sort((a, b) => a - b);
	const percentile = (p: number) => durations.at(Math.ceil(p * durations.length) - 1) ?? null;
	return {
		executions: rows.length,
		completed,
		successes,
		failures,
		failureRate: completed ? failures / completed : null,
		successRate: completed ? successes / completed : null,
		latencySamples: durations.length,
		p50LatencyMs: percentile(0.5),
		p95LatencyMs: percentile(0.95),
	};
}

function examples(rows: Run[], selection: Query['examples']) {
	const sorted =
		selection === 'slowest'
			? rows.filter((row) => row.latency >= 0).sort((a, b) => b.latency - a.latency)
			: rows.filter((row) => selection === 'latest' || failed(row)).sort((a, b) => b.time - a.time);
	return sorted.slice(0, 5).map(({ executionId, workflowId }) => ({ executionId, workflowId }));
}

function difference(value: number | null, previous: number | null) {
	return value === null || previous === null ? null : value - previous;
}

function groupBy<T>(rows: Run[], key: (row: Run) => T) {
	const groups = new Map<T, Run[]>();
	for (const row of rows) {
		const id = key(row);
		const group = groups.get(id);
		if (group) group.push(row);
		else groups.set(id, [row]);
	}
	return groups;
}

export function trends(executions: ExecutionEntity[], query: Query, period: Period) {
	const rows = executions.map(sample);
	const { start, end, earliest, step, buckets, unit } = period;
	const { comparePrevious, metric, limit, breakdown } = query;
	const isCurrent = (row: Run) => row.time >= start;

	function series(runs: Run[], from: number) {
		const bins = groupBy(runs, (row) => Math.floor((row.time - from) / step));
		return Array.from({ length: buckets }, (_, i) => ({
			from: iso(from + i * step),
			...statistics(bins.get(i) ?? []),
		}));
	}

	function report(runs: Run[], from: number, to: number) {
		return {
			from: iso(from),
			to: iso(to),
			totals: statistics(runs),
			series: series(runs, from),
			examples: examples(runs, query.examples),
		};
	}

	function rank(key: 'workflowId' | 'mode' | 'status') {
		const groups = groupBy(rows, (row) => row[key]);
		const ranked = Array.from(groups, ([value, runs]) => {
			const periods = groupBy(runs, isCurrent);
			const current = statistics(periods.get(true) ?? [])[metric];
			const previous = statistics(periods.get(false) ?? [])[metric];
			const delta = difference(current, previous);
			const score = comparePrevious ? (delta === null ? -1 : Math.abs(delta)) : (current ?? -1);
			return {
				value,
				periods,
				score,
				result: { current, ...(comparePrevious && { previous, delta }) },
			};
		});
		ranked.sort((a, b) => b.score - a.score || a.value.localeCompare(b.value));
		return { count: ranked.length, top: ranked.slice(0, limit) };
	}

	const periods = groupBy(rows, isCurrent);
	const current = report(periods.get(true) ?? [], start, end);
	const previous = comparePrevious ? report(periods.get(false) ?? [], earliest, start) : undefined;
	const keys = Object.keys(current.totals) as Array<keyof typeof current.totals>;
	const workflows = rank('workflowId');
	const groups = breakdown === 'workflow' ? workflows : breakdown && rank(breakdown);
	return {
		bucket: unit,
		metric,
		current,
		previous,
		delta:
			previous &&
			Object.fromEntries(
				keys.map((key) => [key, difference(current.totals[key], previous.totals[key])]),
			),
		workflowCount: workflows.count,
		topWorkflows: workflows.top.map(({ value, result }) => ({ workflowId: value, ...result })),
		breakdown: groups && {
			by: breakdown,
			groupCount: groups.count,
			groups: groups.top.map(({ value, periods, result }) => ({
				value,
				...result,
				series: series(periods.get(true) ?? [], start).map((point) => point[metric]),
				previousSeries: comparePrevious
					? series(periods.get(false) ?? [], earliest).map((point) => point[metric])
					: undefined,
			})),
		},
	};
}
