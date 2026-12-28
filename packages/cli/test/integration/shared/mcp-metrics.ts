import type { InternalMetricsSink, MetricAttributes } from '@n8n/backend-services/observability';

/**
 * The attributes that the spec allows on each metric. Each list is written out here on purpose, so
 * that a new attribute in the code fails the tests until someone checks that it holds no user data.
 */
const SPEC_ATTRIBUTES: Record<string, string[]> = {
	'mcp.tool.duration': [
		'n8n.mcp.client.name',
		'n8n.mcp.server.id',
		'n8n.mcp.server.preview',
		'n8n.mcp.tool.kind',
		'n8n.mcp.tool.status',
		'n8n.mcp.tool.error_reason',
		'n8n.mcp.tool.refusal_reason',
	],
	'mcp.request.duration': [
		'mcp.method.name',
		'n8n.mcp.outcome',
		'rpc.status_code',
		'mcp.protocol.version',
	],
	'mcp.tool.result_size': ['n8n.mcp.tool.kind'],
	'mcp.agent.stopped': ['n8n.mcp.server.id'],
	'mcp.oauth.steps': ['n8n.mcp.signin.step', 'n8n.mcp.outcome'],
	'mcp.client.initialized': [
		'n8n.mcp.client.name',
		'n8n.mcp.client.version',
		'mcp.protocol.version',
		'n8n.mcp.client.capabilities',
		'n8n.mcp.client.extensions',
	],
	'mcp.draft.duration': ['n8n.mcp.outcome', 'n8n.mcp.draft.field', 'n8n.mcp.draft.stage'],
	'mcp.builder.action': [
		'n8n.mcp.builder.action',
		'n8n.mcp.builder.result',
		'n8n.mcp.builder.error_reason',
		'n8n.mcp.builder.source',
	],
};

interface RecordedMetric {
	name: string;
	/** Absent for a counter. */
	value?: number;
	unit?: string;
	attributes: MetricAttributes;
}

/** Keeps the metrics in memory in the place of Sentry. */
export function createMetricsRecorder() {
	const recorded: RecordedMetric[] = [];
	const sink = {
		distribution: vi.fn<InternalMetricsSink['distribution']>(),
		count: vi.fn<InternalMetricsSink['count']>(),
	};

	return {
		sink,
		reset() {
			recorded.length = 0;
			sink.distribution.mockReset().mockImplementation((name, value, { unit, attributes }) => {
				recorded.push({ name, value, unit, attributes });
			});
			sink.count.mockReset().mockImplementation((name, { attributes }) => {
				recorded.push({ name, attributes });
			});
		},
		/** The calls of one distribution, with all their arguments. */
		distributions: (name: string) =>
			sink.distribution.mock.calls.filter(([recordedName]) => recordedName === name),
		named: (name: string) => recorded.filter((metric) => metric.name === name),
		/** Names of metrics and attributes that the spec does not have. */
		outsideSpec: () =>
			recorded.flatMap(({ name, attributes }) => {
				const allowed = SPEC_ATTRIBUTES[name];
				if (!allowed) return [name];
				return Object.keys(attributes)
					.filter((key) => key !== 'n8n.mcp.server.type' && !allowed.includes(key))
					.map((key) => `${name}: ${key}`);
			}),
		text: () => JSON.stringify(recorded),
	};
}
