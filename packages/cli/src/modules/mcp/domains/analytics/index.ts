import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import { ExecutionStatusList, WorkflowExecuteModeList } from 'n8n-workflow';
import { z } from 'zod';

import {
	comparePrevious,
	comparison,
	discoverDatasets,
	latencyMetrics,
	rollingWindow,
} from './metrics';
import { getOverview, overviewGuide, overviewInput } from './overview';
import { limits, queryTrends } from './query';
import { operation, type Operation } from '../../operation';

const metrics = {
	executions: 'Started executions, including incomplete runs. Each retry counts separately.',
	completed: 'Executions with status success, error or crashed.',
	successes: 'Executions with status success.',
	failures: 'Executions with status error or crashed.',
	failureRate: 'Failures divided by completed executions (0 to 1).',
	successRate: 'Successes divided by completed executions (0 to 1).',
	latencySamples:
		'Completed runs with a stop time at or after the start time. Elapsed time includes waits.',
	...latencyMetrics,
};

const id = z.string().min(1).max(128);
const timestamp = z.iso
	.datetime({ offset: true })
	.max(29)
	.refine((s) => !/\.\d{4}/.test(s))
	.optional();
const input = z.strictObject({
	window: rollingWindow
		.optional()
		.describe('Rolling period ending now. Defaults to 7d. For custom dates, use from and to.'),
	from: timestamp.describe('Inclusive start (ISO 8601 with zone, up to millisecond precision).'),
	to: timestamp.describe('Exclusive end. At most 31 days after from.'),
	bucket: z
		.enum(['hour', 'day', 'week'])
		.optional()
		.describe('Up to 96 fixed intervals. Defaults to hour for window 24h, otherwise day.'),
	comparePrevious,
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
		.enum(Object.keys(metrics) as (keyof typeof metrics)[])
		.default('executions')
		.describe('Rank groups by absolute change with comparePrevious, otherwise by value.'),
	limit: z
		.int()
		.min(1)
		.max(limits.groups)
		.default(5)
		.describe('Maximum workflows and breakdown groups.'),
});

export type Query = z.output<typeof input>;

const queryName = 'query_execution_trends';
const queryExamples: z.input<typeof input>[] = [
	{
		window: '7d',
		metric: 'failureRate',
		comparePrevious: true,
		breakdown: 'workflow',
		examples: 'errors',
	},
	{ window: '7d', metric: 'p95LatencyMs', breakdown: 'mode', examples: 'slowest' },
];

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
			name: 'get_instance_overview',
			description:
				'Production workflow execution analytics for the instance or a project. Use Insights aggregates for totals, changes, trends and top failing workflows, even on busy instances.',
			risk: 'read',
			scope: 'insights:read',
			enabled,
			input: overviewInput,
			run: getOverview,
		}),
		operation({
			name: queryName,
			description:
				'Compare up to 10,000 retained workflow executions across both periods. Get execution IDs, failures, rates and p50/p95 duration. ' +
				`Filter by status or mode, including manual. See describe_execution_metrics. ${overviewGuide}`,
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
				'Workflow execution analytics metric dictionary: counts, failures, rates, latency, comparisons, limits and example queries.',
			risk: 'read',
			scope: 'execution:list',
			enabled,
			input: z.strictObject({}),
			run: async () => ({
				dataset: 'workflow',
				discoverDatasets,
				metrics,
				limits: {
					...limits,
					hourly: Container.get(LicenseState).isInsightsHourlyDataLicensed(),
					historyDays: Container.get(LicenseState).getInsightsMaxHistory(),
				},
				windows: rollingWindow.options,
				filters: ['projectId', 'workflowId', 'mode', 'status'],
				breakdowns: input.shape.breakdown.unwrap().options,
				queryExamples: queryExamples.map((args) => ({ tool: queryName, arguments: args })),
				coverage,
				production: overviewGuide,
				periods:
					'Group by start time in UTC, from inclusive to exclusive. The last bucket can be shorter. ' +
					'Filters, historyDays (-1 means unlimited) and the execution limit apply to both periods together. ' +
					'Without hourly access, use whole days with daily or weekly buckets.',
				comparison: `${comparison} Undefined changes rank last.`,
				breakdown:
					'Series contain values of the selected metric in bucket order. Totals include groups outside the top results.',
				examples:
					'Choose latest, errors (including crashes), or slowest by elapsed time. Use get_execution with execution:read for details.',
			}),
		}),
	];
}
