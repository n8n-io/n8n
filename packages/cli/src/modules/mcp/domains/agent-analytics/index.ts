import { agentExecutionPublicItemSchema, type AgentExecutionPublicItemDto } from '@n8n/api-types';
import { Container } from '@n8n/di';
import { z } from 'zod';

import { type Operation, operation } from '../../operation';
import { enabled, requireAgent } from '../agents/access';

const HOUR = 60 * 60 * 1000;
const windows = {
	'24h': { step: HOUR, buckets: 24 },
	'7d': { step: 24 * HOUR, buckets: 7 },
	'30d': { step: 24 * HOUR, buckets: 30 },
};
const id = z.string().trim().min(1).max(128);
const input = z.strictObject({
	agentId: id,
	sessionId: id.optional(),
	status: agentExecutionPublicItemSchema.shape.status
		.optional()
		.describe('Filter runs before aggregation.'),
	window: z
		.enum(['24h', '7d', '30d'])
		.default('7d')
		.describe('Rolling period ending now. Hourly for 24h, otherwise daily.'),
	comparePrevious: z
		.boolean()
		.default(false)
		.describe('Include the preceding period of the same length.'),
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
	const latencies = rows.flatMap((row) => row.latencyMs ?? []).sort((a, b) => a - b);
	const tokens = rows.flatMap((row) => row.totalTokens ?? []);
	return {
		executions: rows.length,
		errors,
		errorRate: rows.length ? errors / rows.length : null,
		latencySamples: latencies.length,
		avgLatencyMs: latencies.length ? latencies.reduce((a, b) => a + b) / latencies.length : null,
		p95LatencyMs: latencies[Math.ceil(latencies.length * 0.95) - 1] ?? null,
		tokenSamples: tokens.length,
		totalTokens: tokens.length ? tokens.reduce((a, b) => a + b) : null,
	};
}

type Query = z.output<typeof input>;

function breakdown(rows: Sample[], key: NonNullable<Query['breakdown']>) {
	const groups = new Map<string | null, Sample[]>();
	for (const row of rows) {
		const value = row[key];
		const group = groups.get(value) ?? [];
		group.push(row);
		groups.set(value, group);
	}
	const ranked = [...groups].sort(([, a], [, b]) => b.length - a.length);
	const top = ranked.slice(0, 8).map(([value, group]) => ({ value, ...statistics(group) }));
	const rest = ranked.slice(8).flatMap(([, group]) => group);
	return rest.length ? [...top, { other: true, ...statistics(rest) }] : top;
}

function examples(rows: Sample[], selection: Query['examples']) {
	let ranked = rows;
	if (selection === 'errors') ranked = rows.filter((row) => row.status === 'error');
	if (selection === 'slowest' || selection === 'most_tokens') {
		const key = selection === 'slowest' ? 'latencyMs' : 'totalTokens';
		ranked = rows.filter((row) => row[key] !== null).sort((a, b) => (b[key] ?? 0) - (a[key] ?? 0));
	}
	return ranked.slice(0, 5).map(({ time, ...fields }) => ({
		...fields,
		createdAt: new Date(time).toISOString(),
	}));
}

function period(samples: Sample[], query: Query, end: number, partialThrough: number) {
	const { step, buckets } = windows[query.window];
	const start = end - step * buckets;
	const rows = samples.filter(({ time }) => time >= start && time < end);
	return {
		from: new Date(start).toISOString(),
		to: new Date(end).toISOString(),
		partial: start <= partialThrough,
		totals: statistics(rows),
		examples: examples(rows, query.examples),
		breakdown: query.breakdown ? breakdown(rows, query.breakdown) : undefined,
		series: Array.from({ length: buckets }, (_, i) => {
			const from = start + step * i;
			return {
				from: new Date(from).toISOString(),
				partial: from <= partialThrough,
				...statistics(rows.filter(({ time }) => time >= from && time < from + step)),
			};
		}),
	};
}

export function agentAnalytics(): Operation[] {
	return [
		operation({
			name: 'query_agent_execution_trends',
			description:
				'Compare visible top-level agent runs by creation time. Get error rates (errors / runs), average and p95 latency, tokens and example IDs. Uses the newest 250 matching runs. Do not treat partial periods or buckets as complete.',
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
					{ sessionId, status, offset: 0, limit: 250 },
				);
				const samples = data.map(sample);
				// The list is newest first. More runs can share the last timestamp.
				const partialThrough = count > data.length ? (samples.at(-1)?.time ?? Infinity) : -Infinity;
				const current = period(samples, query, end, partialThrough);
				return {
					agentId,
					current,
					previous: query.comparePrevious
						? period(samples, query, Date.parse(current.from), partialThrough)
						: undefined,
				};
			},
		}),
	];
}
