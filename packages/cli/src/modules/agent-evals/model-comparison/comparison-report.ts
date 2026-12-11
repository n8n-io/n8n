import type {
	ModelAggregate,
	ModelAggregateDelta,
	ModelComparisonCaseRow,
	ModelComparisonReport,
	ModelRef,
} from '@n8n/api-types';

import { modelKeyOf } from './model-key';
import type { ComparisonRow } from '../repositories/model-comparison.repository';
import {
	FINISHED_RUN_STATUSES,
	type RunRow,
} from '../repositories/model-comparison-run.repository';

const known = (values: Array<number | null>): number[] =>
	values.filter((value): value is number => value !== null);

const mean = (values: number[]): number | null =>
	values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;

const difference = (value: number | null, base: number | null): number | null =>
	value === null || base === null ? null : value - base;

/** The change as a percent of the baseline. A baseline of zero or unknown gives no percent. */
const percentOf = (change: number | null, base: number | null): number | null =>
	change === null || base === null || base === 0 ? null : (change / base) * 100;

/** The run that records the reads of its case. Every other run of the case replays them. */
const isRecordingRun = (run: RunRow): boolean => run.isBaseline && run.repeatIndex === 0;

function aggregateModel(ref: ModelRef, isBaseline: boolean, runs: RunRow[]): ModelAggregate {
	const finished = runs.filter((run) => run.status === 'completed' || run.status === 'failed');
	const completed = finished.filter((run) => run.status === 'completed');
	const achieved = completed.filter((run) => run.verdict === 'achieved').length;
	const notAchieved = completed.filter((run) => run.verdict === 'not_achieved').length;
	const costs = known(completed.map((run) => run.costUsd));
	// A failure of the model under test counts against it. A failure of the simulated user, or of the
	// replay itself, says nothing about the model.
	const agentErrors = finished.filter(
		(run) => run.status === 'failed' && run.stopReason === 'agent_error',
	).length;
	const graded = achieved + notAchieved + agentErrors;
	// The first baseline run of a case records the reads from the real services, so it is slower.
	const timed = completed.filter((run) => !isRecordingRun(run));

	return {
		modelKey: modelKeyOf(ref),
		model: ref.model,
		isBaseline,
		runs: finished.length,
		achieved,
		notAchieved,
		// A completed run with no verdict is a run that the goal check did not grade.
		inconclusive: completed.length - achieved - notAchieved,
		failed: finished.length - completed.length,
		achievedRate: graded === 0 ? null : achieved / graded,
		costRuns: costs.length,
		meanCostUsd: mean(costs),
		meanLatencyMs: mean(known(timed.map((run) => run.latencyMs))),
		meanTotalTokens: mean(known(completed.map((run) => run.totalTokens))),
		meanDeviations: mean(completed.map((run) => run.deviations)),
		totalDeviations: completed.reduce((sum, run) => sum + run.deviations, 0),
		meanJudgeCostUsd: mean(known(completed.map((run) => run.judgeCostUsd))),
		delta: null,
	};
}

function deltaFrom(candidate: ModelAggregate, baseline: ModelAggregate): ModelAggregateDelta {
	const meanCostUsd = difference(candidate.meanCostUsd, baseline.meanCostUsd);
	const meanLatencyMs = difference(candidate.meanLatencyMs, baseline.meanLatencyMs);
	return {
		achievedRate: difference(candidate.achievedRate, baseline.achievedRate),
		meanCostUsd,
		meanCostPercent: percentOf(meanCostUsd, baseline.meanCostUsd),
		meanLatencyMs,
		meanLatencyPercent: percentOf(meanLatencyMs, baseline.meanLatencyMs),
	};
}

/** Runs that are over: completed, failed or cancelled. */
export const countFinishedRuns = (runs: RunRow[]): number =>
	runs.filter((run) => FINISHED_RUN_STATUSES.includes(run.status)).length;

const byRepeat = (a: RunRow, b: RunRow) =>
	a.repeatIndex - b.repeatIndex || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function buildCases(runs: RunRow[], goalByThread: Map<string, string>): ModelComparisonCaseRow[] {
	const grouped = new Map<string, RunRow[]>();
	for (const run of runs) {
		grouped.set(run.originalThreadId, [...(grouped.get(run.originalThreadId) ?? []), run]);
	}
	return [...grouped.entries()]
		.map(([originalThreadId, caseRuns]): ModelComparisonCaseRow => {
			const byModel: ModelComparisonCaseRow['byModel'] = {};
			for (const run of [...caseRuns].sort(byRepeat)) {
				byModel[run.modelKey] = [
					...(byModel[run.modelKey] ?? []),
					{
						runId: run.id,
						repeatIndex: run.repeatIndex,
						status: run.status,
						verdict: run.verdict,
						sessionId: run.sessionId,
						verdictReason: run.verdictReason,
					},
				];
			}
			return {
				originalThreadId,
				caseTitle: caseRuns[0].caseTitle,
				goal: goalByThread.get(originalThreadId) ?? null,
				byModel,
			};
		})
		.sort(
			(a, b) =>
				a.caseTitle.localeCompare(b.caseTitle) ||
				a.originalThreadId.localeCompare(b.originalThreadId),
		);
}

/**
 * The report of a comparison, computed from its rows. Finished runs are completed or failed runs. The
 * achieved rate is achieved runs divided by achieved, not achieved and agent error runs. Inconclusive
 * runs and other failures are not in it, and the report shows them apart. Means use completed runs
 * only, and a mean of an unknown value says how many runs it uses. The mean latency leaves out the
 * recording runs. `goalByThread` holds the goal of each original session that is known.
 */
export function buildReport(
	comparison: ComparisonRow,
	runs: RunRow[],
	goalByThread: Map<string, string> = new Map(),
): ModelComparisonReport {
	const refs: Array<{ ref: ModelRef; isBaseline: boolean }> = [
		{ ref: comparison.baseline, isBaseline: true },
		...comparison.models.map((ref) => ({ ref, isBaseline: false })),
	];
	const aggregates = refs.map(({ ref, isBaseline }) =>
		aggregateModel(
			ref,
			isBaseline,
			runs.filter((run) => run.modelKey === modelKeyOf(ref)),
		),
	);
	const baseline = aggregates[0];
	const models = aggregates.map((model) =>
		model.isBaseline ? model : { ...model, delta: deltaFrom(model, baseline) },
	);

	return {
		id: comparison.id,
		agentId: comparison.agentId,
		status: comparison.status,
		baselineModelKey: baseline.modelKey,
		repeats: comparison.repeats,
		totalRuns: runs.length,
		finishedRuns: countFinishedRuns(runs),
		createdAt: comparison.createdAt.toISOString(),
		startedAt: comparison.startedAt?.toISOString() ?? null,
		finishedAt: comparison.finishedAt?.toISOString() ?? null,
		error: comparison.error,
		skipped: comparison.skipped ?? [],
		models,
		cases: buildCases(runs, goalByThread),
	};
}
