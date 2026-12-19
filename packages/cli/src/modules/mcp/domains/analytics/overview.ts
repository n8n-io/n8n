import { Container } from '@n8n/di';
import { ForbiddenError, UserError } from '@n8n/errors';
import { DateTime } from 'luxon';
import { z } from 'zod';

import { type Call, OperationError } from '../../operation';

export const overviewGuide =
	'For production totals on busy instances, use read_operation with get_instance_overview (insights:read).';

const days = { today: 1, '7d': 7, '30d': 30 };

export const overviewInput = z.strictObject({
	window: z
		.enum(['today', '7d', '30d'])
		.default('7d')
		.describe('UTC calendar days through now, including today. Today requires hourly Insights.'),
	projectId: z.string().trim().min(1).max(128).optional(),
	limit: z.int().min(1).max(10).default(5).describe('Maximum workflows ranked by failure count.'),
});

export async function getOverview(
	{ user, signal }: Call,
	{ window, projectId, limit }: z.output<typeof overviewInput>,
) {
	const { InsightsService } = await import('@n8n/backend-module-insights');
	const insights = Container.get(InsightsService);
	const now = DateTime.utc();
	const startDate = now
		.startOf('day')
		.minus({ days: days[window] - 1 })
		.toJSDate();
	const endDate = now.toJSDate();
	const filters = { user, projectId, startDate, endDate, timeZone: 'UTC' };

	try {
		insights.validateDateFiltersLicense({ startDate, endDate });
	} catch (error) {
		if (error instanceof UserError) throw new OperationError(error.message);
		throw error;
	}

	// Insights always computes deviations. Only show them if the preceding period is licensed.
	const previousStart = new Date(startDate.getTime() - (endDate.getTime() - startDate.getTime()));
	let canCompare = true;
	try {
		insights.validateDateFiltersLicense({ startDate: previousStart, endDate: startDate });
	} catch (error) {
		if (!(error instanceof UserError)) throw error;
		canCompare = false;
	}

	signal.throwIfAborted();
	try {
		const [summary, series, workflows] = await Promise.all([
			insights.getInsightsSummary(filters),
			insights.getInsightsByTime(filters),
			insights.getInsightsByWorkflow({ ...filters, sortBy: 'failed:desc', take: limit }),
		]);
		signal.throwIfAborted();
		return {
			from: startDate.toISOString(),
			to: endDate.toISOString(),
			comparison: canCompare
				? `Deviation is current minus the preceding period starting ${previousStart.toISOString()}. It is null without prior executions.`
				: 'Deviations are null because the preceding period exceeds licensed history.',
			summary: canCompare
				? summary
				: Object.fromEntries(
						Object.entries(summary).map(([key, metric]) => [key, { ...metric, deviation: null }]),
					),
			series,
			topFailingWorkflows: workflows.data
				.filter((row) => row.hasReadAccess && row.workflowId !== null && row.failed > 0)
				.map(({ workflowId, workflowName, projectId, total, failed, failureRate }) => ({
					workflowId,
					workflowName,
					projectId,
					total,
					failed,
					failureRate,
				})),
			coverage:
				'Insights aggregates for accessible production workflows. Recent data can lag. Empty intervals are omitted. ' +
				'Use query_execution_trends with execution:list for retained execution IDs, p50/p95, status or manual runs. Counts can differ.',
		};
	} catch (error) {
		if (error instanceof ForbiddenError) throw new OperationError('No access to project insights.');
		throw error;
	}
}
