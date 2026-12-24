import type { Logger } from '@n8n/backend-common';
import { ROOT_CONTEXT, trace, TraceFlags, type Context, type Tracer } from '@opentelemetry/api';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
	AlwaysOnSampler,
	BasicTracerProvider,
	InMemorySpanExporter,
	SimpleSpanProcessor,
	type ReadableSpan,
	type Span,
	type SpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { mock } from 'vitest-mock-extended';

import { InternalSentryRoute, type FinishedTrace } from '../internal-sentry-route';

const REMOTE_PARENT = trace.setSpanContext(ROOT_CONTEXT, {
	traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
	spanId: '00f067aa0ba902b7',
	traceFlags: TraceFlags.SAMPLED,
	isRemote: true,
});

const ROUTE_RESOURCE = resourceFromAttributes({ 'service.name': 'n8n' });

function childOf(span: ReturnType<Tracer['startSpan']>): Context {
	return trace.setSpan(ROOT_CONTEXT, span);
}

function setup({
	keepTrace = () => true,
}: { keepTrace?: (finished: FinishedTrace) => boolean } = {}) {
	const exporter = new InMemorySpanExporter();
	const next = new SimpleSpanProcessor(exporter);
	const logger = mock<Logger>();
	const isActive = vi.fn().mockReturnValue(true);
	const rule = vi.fn(keepTrace);
	const route = new InternalSentryRoute({
		sources: [{ tracerName: 'n8n-mcp', keepTrace: rule }],
		next,
		isActive,
		spanAttributes: { 'sentry.release': 'n8n@1.0.0' },
		resource: ROUTE_RESOURCE,
		logger,
	});
	const provider = new BasicTracerProvider({
		sampler: new AlwaysOnSampler(),
		spanProcessors: [route],
	});
	const tracer = provider.getTracer('n8n-mcp');
	const sentNames = () => exporter.getFinishedSpans().map((span) => span.name);

	return { exporter, next, logger, isActive, rule, route, provider, tracer, sentNames };
}

describe('InternalSentryRoute', () => {
	it('sends a kept trace as a whole when its root ends, with the route resource and attributes', () => {
		const { tracer, rule, exporter, sentNames } = setup();

		const root = tracer.startSpan('root', { attributes: { 'mcp.tool': 'search' } });
		const child = tracer.startSpan('child', {}, childOf(root));
		child.end();
		const sentBeforeRootEnd = sentNames();
		root.end();

		expect(sentBeforeRootEnd).toEqual([]);
		expect(sentNames()).toEqual(['child', 'root']);
		expect(rule).toHaveBeenCalledTimes(1);
		const [, sentRoot] = exporter.getFinishedSpans();
		expect(sentRoot.attributes).toEqual({ 'mcp.tool': 'search', 'sentry.release': 'n8n@1.0.0' });
		expect(sentRoot.resource).toBe(ROUTE_RESOURCE);
	});

	it('drops a trace as a whole when the rule does not keep it', () => {
		const { tracer, sentNames } = setup({ keepTrace: () => false });

		const root = tracer.startSpan('root');
		tracer.startSpan('child', {}, childOf(root)).end();
		root.end();

		expect(sentNames()).toEqual([]);
	});

	it('does not change the span that other processors get', () => {
		const { tracer, sentNames } = setup();

		const root = tracer.startSpan('root') as Span;
		root.end();

		expect(sentNames()).toEqual(['root']);
		expect(root.attributes).toEqual({});
		expect(root.resource).not.toBe(ROUTE_RESOURCE);
	});

	it('ignores a tracer that is not a source', () => {
		const { provider, rule, sentNames } = setup();

		provider.getTracer('n8n-workflow').startSpan('workflow.execute').end();

		expect(rule).not.toHaveBeenCalled();
		expect(sentNames()).toEqual([]);
	});

	it('keeps two requests with one remote trace ID apart', () => {
		const { tracer, sentNames } = setup({ keepTrace: ({ root }) => root.name === 'second' });

		const first = tracer.startSpan('first', {}, REMOTE_PARENT);
		const second = tracer.startSpan('second', {}, REMOTE_PARENT);
		tracer.startSpan('first child', {}, childOf(first)).end();
		tracer.startSpan('second child', {}, childOf(second)).end();
		second.end();
		first.end();

		expect(sentNames()).toEqual(['second child', 'second']);
	});

	it.each([
		[true, ['root', 'open child', 'grandchild']],
		[false, []],
	])(
		'gives a child that is open when the root ends the decision of its trace (keep: %s)',
		(keep, expected) => {
			const { tracer, sentNames } = setup({ keepTrace: () => keep });

			const root = tracer.startSpan('root');
			const openChild = tracer.startSpan('open child', {}, childOf(root));
			root.end();
			const grandchild = tracer.startSpan('grandchild', {}, childOf(openChild));
			openChild.end();
			grandchild.end();

			expect(sentNames()).toEqual(expected);
		},
	);

	it('counts a child that starts after the root ended as a new trace', () => {
		const { tracer, rule } = setup();

		const root = tracer.startSpan('root');
		root.end();
		tracer.startSpan('late', {}, childOf(root)).end();

		expect(rule.mock.calls.map(([finished]) => finished.root.name)).toEqual(['root', 'late']);
	});

	it('drops the oldest held trace above 1,000 held traces, and warns once', () => {
		const { tracer, logger, sentNames } = setup();
		const roots = Array.from({ length: 1002 }, (_, index) => tracer.startSpan(`root ${index}`));

		tracer.startSpan('child of oldest', {}, childOf(roots[0])).end();
		for (const root of roots.slice(0, 3)) root.end();

		expect(sentNames()).toEqual(['root 2']);
		expect(logger.warn).toHaveBeenCalledTimes(1);
	});

	it('holds at most 1,000 spans for a trace, always with the root, and warns once', () => {
		const { tracer, logger, sentNames } = setup();
		const root = tracer.startSpan('root');

		for (let index = 0; index < 1001; index++) {
			tracer.startSpan(`child ${index}`, {}, childOf(root)).end();
		}
		root.end();

		expect(sentNames()).toHaveLength(1000);
		expect(sentNames().slice(-2)).toEqual(['child 998', 'root']);
		expect(logger.warn).toHaveBeenCalledTimes(1);
	});

	it('drops the trace and warns when the rule throws', () => {
		const { tracer, logger, sentNames } = setup({
			keepTrace: () => {
				throw new Error('bad rule');
			},
		});

		const root = tracer.startSpan('root');

		expect(() => root.end()).not.toThrow();
		expect(sentNames()).toEqual([]);
		expect(logger.warn).toHaveBeenCalledWith(expect.any(String), { error: 'bad rule' });
	});

	it('does not hold a span that starts while the route is inactive', () => {
		const { tracer, isActive, sentNames } = setup();
		isActive.mockReturnValue(false);
		const unheld = tracer.startSpan('unheld');
		isActive.mockReturnValue(true);

		tracer.startSpan('held').end();
		unheld.end();

		expect(sentNames()).toEqual(['held']);
	});

	it('sends nothing when it becomes inactive before the root ends', () => {
		const { tracer, isActive, sentNames } = setup();

		tracer.startSpan('before').end();
		const root = tracer.startSpan('after');
		isActive.mockReturnValue(false);
		root.end();

		expect(sentNames()).toEqual(['before']);
	});

	it('flushes and shuts down the next processor, and forgets held traces', async () => {
		const { tracer, next, route, rule } = setup();
		const flush = vi.spyOn(next, 'forceFlush');
		const shutdown = vi.spyOn(next, 'shutdown');
		const root = tracer.startSpan('root');

		await route.forceFlush();
		await route.shutdown();
		root.end();

		expect(flush).toHaveBeenCalledTimes(1);
		expect(shutdown).toHaveBeenCalledTimes(1);
		expect(rule).not.toHaveBeenCalled();
	});

	it('sends the same spans from a shared provider, next to a customer processor', () => {
		const { tracer: ownTracer, exporter: ownExporter } = setup();
		const { route: sharedRoute, exporter: sharedExporter } = setup();
		const customerSpans: ReadableSpan[] = [];
		const customerProcessor = mock<SpanProcessor>();
		customerProcessor.onEnd.mockImplementation((span) => {
			if (span.instrumentationScope.name === 'n8n-workflow') customerSpans.push(span);
		});
		const sharedProvider = new BasicTracerProvider({
			resource: resourceFromAttributes({ 'service.name': 'customer' }),
			sampler: new AlwaysOnSampler(),
			spanProcessors: [customerProcessor, sharedRoute],
		});
		const run = (tracer: Tracer) => {
			const root = tracer.startSpan('root', { attributes: { 'mcp.tool': 'search' } });
			tracer.startSpan('child', {}, childOf(root)).end();
			root.end();
		};

		run(ownTracer);
		run(sharedProvider.getTracer('n8n-mcp'));
		run(sharedProvider.getTracer('n8n-workflow'));

		const summary = (spans: ReadableSpan[]) =>
			spans.map(({ name, attributes, resource }) => ({
				name,
				attributes,
				resource: resource.attributes,
			}));
		const sentryAttributes = { 'sentry.release': 'n8n@1.0.0' };
		expect(summary(ownExporter.getFinishedSpans())).toEqual([
			{ name: 'child', attributes: sentryAttributes, resource: { 'service.name': 'n8n' } },
			{
				name: 'root',
				attributes: { 'mcp.tool': 'search', ...sentryAttributes },
				resource: { 'service.name': 'n8n' },
			},
		]);
		expect(summary(sharedExporter.getFinishedSpans())).toEqual(
			summary(ownExporter.getFinishedSpans()),
		);
		expect(summary(customerSpans)).toEqual([
			{ name: 'child', attributes: {}, resource: { 'service.name': 'customer' } },
			{
				name: 'root',
				attributes: { 'mcp.tool': 'search' },
				resource: { 'service.name': 'customer' },
			},
		]);
	});
});
