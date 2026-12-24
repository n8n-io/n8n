import { SpanStatusCode } from '@opentelemetry/api';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-base';
import { mock } from 'vitest-mock-extended';

import { INTERNAL_SENTRY_SOURCES } from '../internal-sentry-sources';

// The 5% sample reads the trace ID only, so these IDs give a fixed result.
const SAMPLED_TRACE_ID = '00000000000000000000000000000001';
const UNSAMPLED_TRACE_ID = 'ffffffff000000000000000000000000';

function span({
	traceId = UNSAMPLED_TRACE_ID,
	durationMs = 1,
	status = SpanStatusCode.UNSET,
}: { traceId?: string; durationMs?: number; status?: SpanStatusCode } = {}) {
	return mock<ReadableSpan>({
		duration: [Math.floor(durationMs / 1000), (durationMs % 1000) * 1_000_000],
		status: { code: status },
		spanContext: () => ({ traceId, spanId: '00f067aa0ba902b7', traceFlags: 1 }),
	});
}

function keeps(root: ReadableSpan, children: ReadableSpan[] = []) {
	const [source] = INTERNAL_SENTRY_SOURCES;
	return source.keepTrace({ root, spans: [...children, root] });
}

describe('INTERNAL_SENTRY_SOURCES', () => {
	it('lists only the n8n MCP tracer', () => {
		expect(INTERNAL_SENTRY_SOURCES.map(({ tracerName }) => tracerName)).toEqual(['n8n-mcp']);
	});

	it('keeps a trace with a failed span', () => {
		expect(keeps(span(), [span({ status: SpanStatusCode.ERROR })])).toBe(true);
	});

	it.each([
		[999, false],
		[1000, true],
		[2500, true],
	])('keeps a trace whose root took %i ms: %s', (durationMs, expected) => {
		expect(keeps(span({ durationMs }))).toBe(expected);
	});

	it('does not count the duration of a child', () => {
		expect(keeps(span(), [span({ durationMs: 2500 })])).toBe(false);
	});

	it.each([
		[SAMPLED_TRACE_ID, true],
		[UNSAMPLED_TRACE_ID, false],
	])('keeps a fast, successful trace %s only when it is in the sample', (traceId, expected) => {
		expect(keeps(span({ traceId }))).toBe(expected);
	});
});
