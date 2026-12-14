/**
 * The rows of the change page: one row for each example, with the result of the model of now and
 * the result of the model that was tried. Pure, so the rules stay testable without the page.
 */
import type { ModelComparisonCaseRun, ModelComparisonReport } from '@n8n/api-types';

import { shortCaseTitle } from '@/features/agents/utils/case-title';

/** The runs of one model on one example, as one cell. */
export interface DetailCell {
	/** The runs that the goal check graded as achieved or not achieved. */
	graded: number;
	reached: number;
	/** The mean cost. `null` when one run has no price, or there is no run. */
	costUsd: number | null;
	/** The mean time of the model. `null` when no run has one. */
	durationMs: number | null;
	/** The session to show for View. The first run that has one. */
	sessionId: string | null;
}

export type DetailResult = 'met' | 'missed' | 'mixed' | 'none';

export interface DetailRow {
	id: string;
	/** The gold case to replay. `null` when the session is no longer a gold case. */
	goldCaseId: string | null;
	title: string;
	now: DetailCell;
	trying: DetailCell;
	/** The result changed, or the cost or the time moved by 5% or more. */
	changed: boolean;
}

/** A change smaller than this is the same, as on the rows of the Improve page. */
const MOVED_SHARE = 0.05;

const mean = (values: number[]): number | null =>
	values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;

export function detailCell(runs: ModelComparisonCaseRun[]): DetailCell {
	const completed = runs.filter((run) => run.status === 'completed');
	const costs = completed.map((run) => run.costUsd);
	return {
		graded: completed.filter((run) => run.verdict === 'achieved' || run.verdict === 'not_achieved')
			.length,
		reached: completed.filter((run) => run.verdict === 'achieved').length,
		costUsd: costs.length === 0 || costs.includes(null) ? null : mean(costs as number[]),
		durationMs: mean(completed.flatMap(({ latencyMs }) => (latencyMs === null ? [] : [latencyMs]))),
		sessionId: runs.find((run) => run.sessionId)?.sessionId ?? null,
	};
}

export function resultOf(cell: DetailCell): DetailResult {
	if (cell.graded === 0) return 'none';
	if (cell.reached === cell.graded) return 'met';
	return cell.reached === 0 ? 'missed' : 'mixed';
}

const moved = (from: number | null, to: number | null): boolean =>
	from !== null && to !== null && from > 0 && Math.abs(to - from) / from >= MOVED_SHARE;

export function detailRows(
	report: Pick<ModelComparisonReport, 'cases'>,
	nowKey: string,
	tryingKey: string,
): DetailRow[] {
	return report.cases.map((row) => {
		const now = detailCell(row.byModel[nowKey] ?? []);
		const trying = detailCell(row.byModel[tryingKey] ?? []);
		return {
			id: row.originalThreadId,
			goldCaseId: row.goldCaseId,
			title: shortCaseTitle(row.caseTitle),
			now,
			trying,
			changed:
				resultOf(now) !== resultOf(trying) ||
				moved(now.costUsd, trying.costUsd) ||
				moved(now.durationMs, trying.durationMs),
		};
	});
}
