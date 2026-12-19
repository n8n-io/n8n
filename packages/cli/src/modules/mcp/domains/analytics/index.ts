import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import { ExecutionStatusList, WorkflowExecuteModeList } from 'n8n-workflow';
import { z } from 'zod';

import { limits, queryTrends } from './query';
import { operation, type Operation } from '../../operation';

const metrics = {
	executions: 'Started executions, including incomplete runs. Each retry counts separately.',
	completed: 'Executions with status success, error or crashed.',
	successes: 'Executions with status success.',
	failures: 'Executions with status error or crashed.',
	failureRate: 'Failures divided by completed executions (0 to 1).',
	successRate: 'Successes divided by completed executions (0 to 1).',
	latencySamples: 'Completed runs with a stop time at or after the start time.',
	p50LatencyMs: 'Nearest-rank 50th percentile of elapsed milliseconds, including waits.',
	p95LatencyMs: 'Nearest-rank 95th percentile of elapsed milliseconds, including waits.',
};

const id = z.string().min(1).max(128);
const timestamp = z.iso
	.datetime({ offset: true })
	.max(29)
	.refine((s) => !/\.\d{4}/.test(s))
	.optional();
const input = z.strictObject({
	window: z
		.enum(['24h', '7d', '30d'])
		.optional()
		.describe('Rolling period ending now. Defaults to 7d. For custom dates, use from and to.'),
	from: timestamp.describe('Inclusive start (ISO 8601 with zone, up to millisecond precision).'),
	to: timestamp.describe('Exclusive end. At most 31 days after from.'),
	bucket: z
		.enum(['hour', 'day', 'week'])
		.optional()
		.describe('Up to 96 fixed intervals. Defaults to hour for window 24h, otherwise day.'),
	comparePrevious: z
		.boolean()
		.default(false)
		.describe('Include the preceding period of the same length.'),
	examples: z
		.enum(['latest', 'errors', 'slowest'])
		.default('latest')
		.describe('Return up to five workflow and execution ID pairs per period.'),
	projectId: id.optional(),
	workflowId: id.optional(),
	mode: z.enum(WorkflowExecuteModeList).optional(),
	status: z.enum(ExecutionStatusList).optional(),
	breakdown: z.enum(['workflow', 'mode', 'status']).optional(),
	metric: z
		.enum(Object.keys(metrics) as Array<keyof typeof metrics>)
		.default('executions')
		.describe('Rank groups by absolute change with comparePrevious, otherwise by value.'),
	limit: z.int().min(1).max(10).default(5).describe('Maximum workflows and breakdown groups.'),
});

export type Query = z.output<typeof input>;

const coverage =
	'Only retained, accessible control-plane executions with a start time. Save settings, pruning and deletion can leave gaps. Zero does not prove inactivity.';

function enabled() {
	return (
		Container.get(ModuleRegistry).isActive('insights') &&
		Container.get(LicenseState).isInsightsDashboardLicensed()
	);
}

export function analyticsActions(): Operation[] {
	return [
		operation({
			name: 'query_execution_trends',
			description:
				'Analyze workflow execution counts, failures, rates and p50/p95 duration. Compare periods and identify top changes. ' +
				'Up to 10,000 retained executions across both periods. See describe_execution_metrics.',
			direct: true,
			risk: 'read',
			scope: 'execution:list',
			enabled,
			input,
			run: async (call, args) => ({ ...(await queryTrends(call, args)), coverage }),
		}),
		operation({
			name: 'describe_execution_metrics',
			description:
				'Execution analytics metric dictionary: counts, failures, rates, latency percentiles, comparison, coverage and query limits.',
			risk: 'read',
			scope: 'execution:list',
			enabled,
			input: z.strictObject({}),
			run: async () => ({
				metrics,
				limits,
				coverage,
				periods:
					'Group by start time in UTC. The last bucket can be shorter. Filters apply before aggregation in both periods. The row limit applies to both periods together.',
				comparison:
					'Delta is current minus previous. Rates and percentiles without observations are null. Undefined changes are null and rank last.',
				breakdown:
					'Series contain values of the selected metric in bucket order. Totals include groups outside the top results.',
				examples:
					'Choose latest, errors (including crashes), or slowest by elapsed time. Use get_execution with execution:read for details.',
			}),
		}),
	];
}
