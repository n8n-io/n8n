import { ROOT_CONTEXT, SpanStatusCode } from '@opentelemetry/api';
import { hrTimeToMilliseconds } from '@opentelemetry/core';
import { SamplingDecision, TraceIdRatioBasedSampler } from '@opentelemetry/sdk-trace-base';

import type { FinishedTrace, InternalSentrySource } from './internal-sentry-route';
import { MCP_TRACER_NAME } from './tracer-names';

const SLOW_MCP_TRACE_MS = 1000;
const MCP_SAMPLE_RATIO = 0.05;

const mcpSampler = new TraceIdRatioBasedSampler(MCP_SAMPLE_RATIO);

function keepMcpTrace({ root, spans }: FinishedTrace): boolean {
	if (spans.some(({ status }) => status.code === SpanStatusCode.ERROR)) return true;
	if (hrTimeToMilliseconds(root.duration) >= SLOW_MCP_TRACE_MS) return true;

	const { decision } = mcpSampler.shouldSample(ROOT_CONTEXT, root.spanContext().traceId);
	return decision === SamplingDecision.RECORD_AND_SAMPLED;
}

export const INTERNAL_SENTRY_SOURCES: InternalSentrySource[] = [
	{ tracerName: MCP_TRACER_NAME, keepTrace: keepMcpTrace },
];
