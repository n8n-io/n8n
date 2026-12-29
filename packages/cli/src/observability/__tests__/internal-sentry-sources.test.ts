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
	method,
	errorReported,
}: {
	traceId?: string;
	durationMs?: number;
	status?: SpanStatusCode;
	method?: string;
	errorReported?: boolean;
} = {}) {
	return mock<ReadableSpan>({
		attributes: {
			...(method && { 'mcp.method.name': method }),
			...(errorReported && { 'n8n.mcp.error_reported': true }),
		},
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

	it('keeps a fast tool call that failed', () => {
		const failed = span({ method: 'tools/call', status: SpanStatusCode.ERROR });

		expect(keeps(failed)).toBe(true);
	});

	it('keeps a fast, successful trace that an n8n error in Sentry links to', () => {
		expect(keeps(span(), [span({ errorReported: true })])).toBe(true);
	});

	it.each([
		['tools/call', 4999, false],
		['tools/call', 5000, true],
		['tools/list', 999, false],
		['tools/list', 1000, true],
		['subscriptions/listen', 3_600_000, false],
		[undefined, 999, false],
		[undefined, 1000, true],
	])('keeps a slow trace of the method %s after %i ms: %s', (method, durationMs, expected) => {
		expect(keeps(span({ method, durationMs }))).toBe(expected);
	});

	it('keeps a notification stream that failed or is in the sample', () => {
		const method = 'subscriptions/listen';

		expect(keeps(span({ method, status: SpanStatusCode.ERROR }))).toBe(true);
		expect(keeps(span({ method, traceId: SAMPLED_TRACE_ID }))).toBe(true);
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
