import { MCP_ATTR } from '@n8n/backend-services/observability';
import { TracingSourcesConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { ROOT_CONTEXT, SpanStatusCode } from '@opentelemetry/api';
import { hrTimeToMilliseconds } from '@opentelemetry/core';
import {
	SamplingDecision,
	TraceIdRatioBasedSampler,
	type ReadableSpan,
} from '@opentelemetry/sdk-trace-base';

import type { FinishedTrace, InternalSentrySource } from './internal-sentry-route';
import { MCP_TRACER_NAME } from './tracer-names';

const TOOL_CALL_METHOD = 'tools/call';
/** Opens a stream for notifications, which stays open until the client closes it. */
const NOTIFICATION_STREAM_METHOD = 'subscriptions/listen';

const SLOW_TOOL_CALL_MS = 5000;
const SLOW_REQUEST_MS = 1000;
const MCP_SAMPLE_RATIO = 0.05;

const mcpSampler = new TraceIdRatioBasedSampler(MCP_SAMPLE_RATIO);

function slowLimitMs({ attributes }: ReadableSpan): number {
	switch (attributes[MCP_ATTR.METHOD_NAME]) {
		case TOOL_CALL_METHOD:
			return SLOW_TOOL_CALL_MS;
		case NOTIFICATION_STREAM_METHOD:
			return Infinity;
		default:
			return SLOW_REQUEST_MS;
	}
}

/** On the internal instance, which gets few of these requests. */
function keepsAll({ attributes }: ReadableSpan): boolean {
	return (
		attributes[MCP_ATTR.SERVER_TYPE] === 'custom' &&
		Container.get(TracingSourcesConfig).internalSentryKeepAllCustomMcpTraces
	);
}

function keepMcpTrace({ root, spans }: FinishedTrace): boolean {
	if (spans.some(({ status }) => status.code === SpanStatusCode.ERROR)) return true;
	if (hrTimeToMilliseconds(root.duration) >= slowLimitMs(root)) return true;
	if (keepsAll(root)) return true;

	const { decision } = mcpSampler.shouldSample(ROOT_CONTEXT, root.spanContext().traceId);
	return decision === SamplingDecision.RECORD_AND_SAMPLED;
}

export const INTERNAL_SENTRY_SOURCES: InternalSentrySource[] = [
	{ tracerName: MCP_TRACER_NAME, keepTrace: keepMcpTrace },
];
