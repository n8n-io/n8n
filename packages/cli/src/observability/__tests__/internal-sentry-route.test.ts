import type { Logger } from '@n8n/backend-common';
import {
	ROOT_CONTEXT,
	SpanStatusCode,
	trace,
	TraceFlags,
	type Context,
	type Tracer,
} from '@opentelemetry/api';
import {
	AlwaysOnSampler,
	BasicTracerProvider,
	type ReadableSpan,
} from '@opentelemetry/sdk-trace-base';
import { mock } from 'vitest-mock-extended';

import { InternalSentryRoute, type FinishedTrace } from '../internal-sentry-route';

const REMOTE_PARENT = trace.setSpanContext(ROOT_CONTEXT, {
	traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
	spanId: '00f067aa0ba902b7',
	traceFlags: TraceFlags.SAMPLED,
	isRemote: true,
});

function childOf(span: ReturnType<Tracer['startSpan']>): Context {
	return trace.setSpan(ROOT_CONTEXT, span);
}

function setup({
	keepTrace = () => true,
}: { keepTrace?: (finished: FinishedTrace) => boolean } = {}) {
	const sent: ReadableSpan[] = [];
	const queue = {
		add: vi.fn((spans: ReadableSpan[]) => {
			sent.push(...spans);
			return true;
		}),
		forceFlush: vi.fn(async () => {}),
		shutdown: vi.fn(async () => {}),
	};
	const logger = mock<Logger>();
	const isActive = vi.fn().mockReturnValue(true);
	const rule = vi.fn(keepTrace);
	const route = new InternalSentryRoute({
		sources: [{ tracerName: 'internal-feature', keepTrace: rule }],
		queue,
		isActive,
		spanAttributes: () => ({ 'sentry.release': 'n8n@1.0.0' }),
		logger,
	});
	const provider = new BasicTracerProvider({
		sampler: new AlwaysOnSampler(),
		spanProcessors: [route],
	});
	const tracer = provider.getTracer('internal-feature');
	const sentNames = () => sent.map((span) => span.name);

	return { sent, queue, logger, isActive, rule, route, provider, tracer, sentNames };
}

describe('InternalSentryRoute', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('sends a kept trace as a whole when its root ends, with the route attributes', () => {
		const { tracer, rule, sent, sentNames } = setup();

		const root = tracer.startSpan('root', { attributes: { 'feature.key': 'search' } });
		const child = tracer.startSpan('child', {}, childOf(root));
		child.end();
		const sentBeforeRootEnd = sentNames();
		root.end();

		expect(sentBeforeRootEnd).toEqual([]);
		expect(sentNames()).toEqual(['child', 'root']);
		expect(rule).toHaveBeenCalledTimes(1);
		const [, sentRoot] = sent;
		expect(sentRoot.attributes).toEqual({ 'feature.key': 'search', 'sentry.release': 'n8n@1.0.0' });
	});

	it('drops a trace as a whole when the rule does not keep it', () => {
		const { tracer, logger, sentNames } = setup({ keepTrace: () => false });

		const root = tracer.startSpan('root');
		tracer.startSpan('child', {}, childOf(root)).end();
		root.end();

		expect(sentNames()).toEqual([]);
		expect(logger.warn).not.toHaveBeenCalled();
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

	it.each([
		[true, ['root', 'late']],
		[false, []],
	])(
		'gives a child that starts after the root ended the decision of its trace (keep: %s)',
		(keep, expected) => {
			const { tracer, rule, sentNames } = setup({ keepTrace: () => keep });

			const root = tracer.startSpan('root');
			root.end();
			tracer.startSpan('late', {}, childOf(root)).end();

			expect(sentNames()).toEqual(expected);
			expect(rule).toHaveBeenCalledTimes(1);
		},
	);

	it('keeps a span that fails under an ended child in the trace of the open root', () => {
		const { tracer, sentNames } = setup({
			keepTrace: ({ spans }) => spans.some(({ status }) => status.code === SpanStatusCode.ERROR),
		});

		const root = tracer.startSpan('root');
		const child = tracer.startSpan('child', {}, childOf(root));
		child.end();
		const late = tracer.startSpan('failed', {}, childOf(child));
		late.setStatus({ code: SpanStatusCode.ERROR });
		late.end();
		root.end();

		expect(sentNames()).toEqual(['child', 'failed', 'root']);
	});

	function startTrace(tracer: Tracer, name: string, spanCount: number) {
		const root = tracer.startSpan(name);
		for (let index = 1; index < spanCount; index++) {
			tracer.startSpan(`${name} child`, {}, childOf(root)).end();
		}
		return root;
	}

	const countByName = (names: string[]) =>
		names.reduce<Record<string, number>>((counts, name) => {
			counts[name] = (counts[name] ?? 0) + 1;
			return counts;
		}, {});

	it('drops the oldest open trace as a whole above 10,000 open spans, and warns', () => {
		const { tracer, logger, sentNames } = setup();
		const oldest = startTrace(tracer, 'oldest', 5000);
		const openChild = tracer.startSpan('oldest open child', {}, childOf(oldest));
		const newer = startTrace(tracer, 'newer', 2);
		const newest = startTrace(tracer, 'newest', 4999);

		openChild.end();
		for (const root of [oldest, newer, newest]) root.end();

		expect(countByName(sentNames())).toEqual({
			newer: 1,
			'newer child': 1,
			newest: 1,
			'newest child': 4998,
		});
		expect(logger.warn).toHaveBeenCalledTimes(1);
	});

	it('drops a trace that is above 10,000 spans on its own as a whole', () => {
		const { tracer, logger, sentNames } = setup();

		startTrace(tracer, 'large', 10_002).end();
		tracer.startSpan('next').end();

		expect(sentNames()).toEqual(['next']);
		expect(logger.warn).toHaveBeenCalledTimes(1);
	});

	it('logs dropped traces at most once a minute, with their total', () => {
		vi.useFakeTimers();
		const { tracer, logger } = setup();
		const dropTrace = () => startTrace(tracer, 'large', 10_002).end();

		dropTrace();
		dropTrace();
		const warningsInFirstMinute = [...logger.warn.mock.calls];
		vi.advanceTimersByTime(60_000);
		dropTrace();

		expect(warningsInFirstMinute).toEqual([[expect.any(String), { droppedTraces: 1 }]]);
		expect(logger.warn).toHaveBeenCalledTimes(2);
		expect(logger.warn).toHaveBeenLastCalledWith(expect.any(String), { droppedTraces: 3 });
	});

	it('drops a trace that the queue refuses, also its later children, and counts it', () => {
		const { tracer, queue, logger } = setup();
		queue.add.mockReturnValueOnce(false);

		const root = tracer.startSpan('root');
		root.end();
		tracer.startSpan('late', {}, childOf(root)).end();

		expect(queue.add).toHaveBeenCalledTimes(1);
		expect(logger.warn).toHaveBeenCalledWith(expect.any(String), { droppedTraces: 1 });
	});

	it('stops counting the spans of a trace when it is decided', () => {
		const { tracer, logger, sentNames } = setup();
		const open = tracer.startSpan('open');

		for (const name of ['first', 'second', 'third']) startTrace(tracer, name, 5000).end();
		open.end();

		expect(sentNames()).toHaveLength(15_001);
		expect(logger.warn).not.toHaveBeenCalled();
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
		const { tracer, isActive, logger, sentNames } = setup();

		tracer.startSpan('before').end();
		const root = tracer.startSpan('after');
		isActive.mockReturnValue(false);
		root.end();

		expect(sentNames()).toEqual(['before']);
		expect(logger.warn).not.toHaveBeenCalled();
	});

	it('flushes and shuts down the queue, and forgets held traces', async () => {
		const { tracer, queue, route, rule, logger } = setup();
		const root = tracer.startSpan('root');

		await route.forceFlush();
		await route.shutdown();
		root.end();

		expect(queue.forceFlush).toHaveBeenCalledTimes(1);
		expect(queue.shutdown).toHaveBeenCalledTimes(1);
		expect(rule).not.toHaveBeenCalled();
		expect(logger.warn).not.toHaveBeenCalled();
	});
});
