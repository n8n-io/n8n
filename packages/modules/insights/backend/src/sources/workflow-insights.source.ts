import {
	INSIGHTS_WORKFLOW_SORT_OPTIONS,
	type InsightsGranularity,
	type InsightsSourceMetric,
} from '@n8n/api-types';
import type {
	InsightsSource,
	InsightsSourceBreakdownQuery,
	InsightsSourceReportQuery,
} from '@n8n/backend-services';
import { Service } from '@n8n/di';

import { InsightsService } from '../insights.service';

const METRICS: InsightsSourceMetric[] = [
	{ id: 'total', unit: 'count', additive: true, inSeries: true },
	{ id: 'succeeded', unit: 'count', additive: true, inSeries: true },
	{ id: 'failed', unit: 'count', additive: true, inSeries: true },
	{ id: 'failureRate', unit: 'ratio', additive: false, inSeries: true },
	{ id: 'averageRunTime', unit: 'millisecond', additive: false, inSeries: true },
	{ id: 'timeSaved', unit: 'minute', additive: true, inSeries: true },
];

/** The production executions of workflows. */
@Service()
export class WorkflowInsightsSource implements InsightsSource {
	readonly id = 'workflows';

	readonly readScope = 'insights:list';

	/** All users with Insights see the summary and the time saved. The rest is the dashboard. */
	readonly withoutDashboardLicense = { totals: true, seriesMetrics: ['timeSaved'] };

	readonly granularities: InsightsGranularity[] = ['day', 'hour', 'week'];

	readonly metrics = METRICS;

	readonly breakdowns = [
		{
			dimension: 'workflow',
			metrics: METRICS.map(({ id }) => id),
			sortOptions: [...INSIGHTS_WORKFLOW_SORT_OPTIONS],
		},
	];

	constructor(private readonly insightsService: InsightsService) {}

	async getReport(query: InsightsSourceReportQuery) {
		const [totals, series] = await Promise.all([
			query.part === 'series' ? undefined : this.getTotals(query),
			query.part === 'totals' ? undefined : this.getSeries(query),
		]);
		return { totals, series };
	}

	private async getSeries(query: InsightsSourceReportQuery) {
		// This query reads only the time saved, so it returns only the buckets that have some.
		const onlyTimeSaved = query.metrics?.every((metric) => metric === 'timeSaved');
		return onlyTimeSaved
			? await this.insightsService.getTimeSavedInsightsByTime(query)
			: await this.insightsService.getInsightsByTime(query);
	}

	private async getTotals(query: InsightsSourceReportQuery) {
		const { total, failed, failureRate, averageRunTime, timeSaved } =
			await this.insightsService.getInsightsSummary(query);
		const succeeded = {
			value: total.value - failed.value,
			deviation:
				total.deviation === null || failed.deviation === null
					? null
					: total.deviation - failed.deviation,
		};
		return {
			total: toTotal(total),
			succeeded,
			failed: toTotal(failed),
			failureRate: toTotal(failureRate),
			averageRunTime: toTotal(averageRunTime),
			timeSaved: toTotal(timeSaved),
		};
	}

	async getBreakdown(query: InsightsSourceBreakdownQuery) {
		const { count, data } = await this.insightsService.getInsightsByWorkflow(query);
		return {
			count,
			data: data.map((row) => ({
				id: row.workflowId,
				attributes: {
					workflowName: row.workflowName,
					hasReadAccess: row.hasReadAccess,
					projectId: row.projectId,
					projectName: row.projectName,
				},
				values: {
					total: row.total,
					succeeded: row.succeeded,
					failed: row.failed,
					failureRate: row.failureRate,
					averageRunTime: row.averageRunTime,
					timeSaved: row.timeSaved,
				},
			})),
		};
	}
}

function toTotal({ value, deviation }: { value: number; deviation: number | null }) {
	return { value, deviation };
}
