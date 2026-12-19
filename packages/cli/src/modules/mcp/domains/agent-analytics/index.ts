import { agentExecutionPublicItemSchema, type AgentExecutionPublicItemDto } from '@n8n/api-types';
import { Container } from '@n8n/di';
import { z } from 'zod';

import { type Operation, operation } from '../../operation';
import { agentsModule, enabled, requireAgent } from '../agents/access';
import {
	comparePrevious,
	comparison,
	discoverDatasets,
	exampleLimit,
	latencyMetrics,
	rollingWindow,
} from '../analytics/metrics';
import {
	bucketRows,
	comparePeriods,
	defaultBucket,
	groupBy,
	intervals,
	iso,
	latencyStats,
	windows,
} from '../analytics/trend-math';

const limits = { executions: 250, groups: 8, examples: exampleLimit };
const id = z.string().trim().min(1).max(128);
const input = z.strictObject({
	agentId: id,
	sessionId: id.optional(),
	status: agentExecutionPublicItemSchema.shape.status
		.optional()
		.describe('Filter runs before aggregation.'),
	window: rollingWindow
		.default('7d')
		.describe('Rolling period ending now. Hourly for 24h, otherwise daily.'),
	comparePrevious,
	breakdown: z
		.enum(['source', 'status'])
		.optional()
		.describe('Group period totals by the eight most frequent values and combine the rest.'),
	examples: z
		.enum(['latest', 'errors', 'slowest', 'most_tokens'])
		.default('latest')
		.describe('Get up to five IDs per period. Use sessionId to narrow the next query.'),
});

function sample(row: AgentExecutionPublicItemDto) {
	const duration =
		row.startedAt && row.stoppedAt ? Date.parse(row.stoppedAt) - Date.parse(row.startedAt) : NaN;
	return {
		executionId: row.executionId,
		sessionId: row.sessionId,
		time: Date.parse(row.createdAt),
		status: row.status,
		source: row.source,
		latencyMs: duration >= 0 ? duration : null,
		totalTokens: row.usage.totalTokens,
	};
}

type Sample = ReturnType<typeof sample>;

function statistics(rows: Sample[]) {
	const errors = rows.filter((row) => row.status === 'error').length;
	const tokens = rows.flatMap((row) => row.totalTokens ?? []);
	return {
		executions: rows.length,
		errors,
		errorRate: rows.length ? errors / rows.length : null,
		...latencyStats(rows),
		tokenSamples: tokens.length,
		totalTokens: tokens.length ? tokens.reduce((a, b) => a + b) : null,
	};
}

type Query = z.output<typeof input>;

function breakdown(rows: Sample[], key: NonNullable<Query['breakdown']>) {
	const groups = groupBy(rows, (row) => row[key]);
	const ranked = [...groups].sort(([, a], [, b]) => b.length - a.length);
	const top = ranked
		.slice(0, limits.groups)
		.map(([value, group]) => ({ value, ...statistics(group) }));
	const rest = ranked.slice(limits.groups).flatMap(([, group]) => group);
	return rest.length ? [...top, { other: true, ...statistics(rest) }] : top;
}

function examples(rows: Sample[], selection: Query['examples']) {
	let ranked = rows;
	if (selection === 'errors') ranked = rows.filter((row) => row.status === 'error');
	if (selection === 'slowest' || selection === 'most_tokens') {
		const key = selection === 'slowest' ? 'latencyMs' : 'totalTokens';
		ranked = rows.filter((row) => row[key] !== null).sort((a, b) => (b[key] ?? 0) - (a[key] ?? 0));
	}
	return ranked.slice(0, limits.examples).map(({ time, ...fields }) => ({
		...fields,
		createdAt: iso(time),
	}));
}

function period(samples: Sample[], query: Query, end: number, partialThrough: number) {
	const step = intervals[defaultBucket(query.window)];
	const start = end - windows[query.window];
	const rows = samples.filter(({ time }) => time >= start && time < end);
	return {
		from: iso(start),
		to: iso(end),
		partial: start <= partialThrough,
		totals: statistics(rows),
		examples: examples(rows, query.examples),
		breakdown: query.breakdown ? breakdown(rows, query.breakdown) : undefined,
		series: bucketRows(rows, start, step, (end - start) / step).map((bin) => ({
			from: iso(bin.from),
			partial: bin.from <= partialThrough,
			...statistics(bin.rows),
		})),
	};
}

const queryName = 'query_agent_execution_trends';
const queryExamples: z.input<typeof input>[] = [
	{
		agentId: '<agentId>',
		window: '7d',
		comparePrevious: true,
		breakdown: 'source',
		examples: 'errors',
	},
	{ agentId: '<agentId>', window: '24h', breakdown: 'status', examples: 'most_tokens' },
];

const dictionary = {
	dataset: 'agent',
	discoverDatasets,
	metrics: {
		executions: 'Visible top-level runs for one agent, including incomplete runs.',
		errors: 'Runs with status error.',
		errorRate: 'Errors divided by all runs, including incomplete runs (0 to 1).',
		latencySamples: 'Runs with a start time and a stop time at or after it.',
		...latencyMetrics,
		tokenSamples: 'Runs with a reported token count.',
		totalTokens: 'Sum of reported token counts. Null if no run reports usage.',
	},
	limits,
	windows: rollingWindow.options,
	filters: ['agentId', 'sessionId', 'status'],
	breakdowns: input.shape.breakdown.unwrap().options,
	queryExamples: queryExamples.map((args) => ({
		tool: 'read_operation',
		arguments: { name: queryName, input: args },
	})),
	coverage:
		'Only the newest 250 matching runs count across both periods. Check partial on each period and bucket. Filter by sessionId or status to narrow the query.',
	periods:
		'Group by creation time in UTC, from inclusive to exclusive. Use hourly buckets for 24h and daily buckets for 7d or 30d.',
	comparison: `${comparison} If either period is partial, delta and relativeChange are null.`,
	breakdown: 'Each period shows the eight most frequent values and combines the rest as other.',
	examples: 'Replace <agentId> with an agent ID. Choose latest, errors, slowest or most_tokens.',
};

export function agentAnalytics(): Operation[] {
	return [
		operation({
			name: queryName,
			description:
				'Compare visible top-level agent runs by creation time, error rate, average and p50/p95 latency and tokens. ' +
				'Only the newest 250 matching runs count. Check partial periods and buckets. See describe_agent_execution_metrics.',
			risk: 'read',
			scope: 'agent:read',
			enabled,
			input,
			run: async (call, query) => {
				call.signal.throwIfAborted();
				const { agentId, sessionId, status } = query;
				const { services } = await requireAgent(call, agentId, 'agent:read');
				const end = Date.now();
				const { count, data } = await Container.get(services.AgentPublicRunService).listExecutions(
					call.user,
					agentId,
					{ sessionId, status, offset: 0, limit: limits.executions },
				);
				const samples = data.map(sample);
				// The list is newest first. More runs can share the last timestamp.
				const partialThrough = count > data.length ? (samples.at(-1)?.time ?? Infinity) : -Infinity;
				const current = period(samples, query, end, partialThrough);
				const previous = query.comparePrevious
					? period(samples, query, end - windows[query.window], partialThrough)
					: undefined;
				return {
					agentId,
					bucket: defaultBucket(query.window),
					current,
					previous,
					...comparePeriods(current, previous),
				};
			},
		}),
		operation({
			name: 'describe_agent_execution_metrics',
			description:
				'Agent execution analytics metric dictionary: errors, latency, token usage, comparisons, limits and example queries.',
			risk: 'read',
			scope: 'agent:read',
			enabled,
			input: z.strictObject({}),
			run: async (call) => {
				await agentsModule(call);
				return dictionary;
			},
		}),
	];
}
