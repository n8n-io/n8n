import type { Logger } from '@n8n/backend-common';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { trace, type Attributes, type Context } from '@opentelemetry/api';
import type { Resource } from '@opentelemetry/resources';
import type { ReadableSpan, Span, SpanProcessor } from '@opentelemetry/sdk-trace-base';

import { withResourceAndAttributes } from './span-resource';

const MAX_HELD_TRACES = 1000;
const MAX_SPANS_PER_TRACE = 1000;

export type FinishedTrace = { root: ReadableSpan; spans: ReadableSpan[] };

export type InternalSentrySource = {
	tracerName: string;
	keepTrace: (trace: FinishedTrace) => boolean;
};

type InternalSentryRouteOptions = {
	sources: InternalSentrySource[];
	next: SpanProcessor;
	isActive: () => boolean;
	spanAttributes: Attributes;
	resource: Resource;
	logger: Logger;
};

type HeldTrace = {
	source: InternalSentrySource;
	root: ReadableSpan;
	spans: ReadableSpan[];
	state: 'held' | 'kept' | 'dropped';
};

/**
 * Holds the spans of a trace until its root ends, then sends or drops the trace as a whole.
 */
export class InternalSentryRoute implements SpanProcessor {
	private readonly traceOfOpenSpan = new WeakMap<object, HeldTrace>();

	private readonly heldTraces = new Set<HeldTrace>();

	private hasWarnedAboutHeldTraces = false;

	private hasWarnedAboutSpans = false;

	constructor(private readonly options: InternalSentryRouteOptions) {}

	onStart(span: Span, parentContext: Context): void {
		const source = this.options.sources.find(
			({ tracerName }) => tracerName === span.instrumentationScope.name,
		);
		if (!source || !this.options.isActive()) return;

		const parent = trace.getSpan(parentContext);
		const parentTrace = parent && this.traceOfOpenSpan.get(parent);
		this.traceOfOpenSpan.set(span, parentTrace ?? this.holdNewTrace(source, span));
	}

	onEnd(span: ReadableSpan): void {
		const held = this.traceOfOpenSpan.get(span);
		if (!held) return;
		this.traceOfOpenSpan.delete(span);

		if (held.state === 'kept') return this.forward(span);
		if (held.state === 'dropped') return;
		if (span === held.root) return this.decide(held);
		this.collect(held, span);
	}

	async forceFlush(): Promise<void> {
		await this.options.next.forceFlush();
	}

	async shutdown(): Promise<void> {
		for (const held of this.heldTraces) this.drop(held);
		await this.options.next.shutdown();
	}

	private holdNewTrace(source: InternalSentrySource, root: ReadableSpan): HeldTrace {
		if (this.heldTraces.size >= MAX_HELD_TRACES) this.dropOldestTrace();

		const held: HeldTrace = { source, root, spans: [], state: 'held' };
		this.heldTraces.add(held);
		return held;
	}

	private dropOldestTrace(): void {
		const [oldest] = this.heldTraces;
		this.drop(oldest);
		if (this.hasWarnedAboutHeldTraces) return;

		this.hasWarnedAboutHeldTraces = true;
		this.options.logger.warn(
			`More than ${MAX_HELD_TRACES} internal traces are open, so n8n drops the oldest ones`,
		);
	}

	private drop(held: HeldTrace): void {
		held.state = 'dropped';
		held.spans = [];
		this.heldTraces.delete(held);
	}

	private collect(held: HeldTrace, span: ReadableSpan): void {
		// One place stays free for the root.
		if (held.spans.length < MAX_SPANS_PER_TRACE - 1) {
			held.spans.push(span);
			return;
		}
		if (this.hasWarnedAboutSpans) return;

		this.hasWarnedAboutSpans = true;
		this.options.logger.warn(
			`An internal trace has more than ${MAX_SPANS_PER_TRACE} spans, so n8n drops the rest`,
		);
	}

	private decide(held: HeldTrace): void {
		const spans = [...held.spans, held.root];
		const keep = this.keepsTrace(held, spans);
		this.drop(held);
		if (!keep) return;

		held.state = 'kept';
		for (const span of spans) this.forward(span);
	}

	private keepsTrace({ source, root }: HeldTrace, spans: ReadableSpan[]): boolean {
		try {
			return source.keepTrace({ root, spans });
		} catch (error) {
			this.options.logger.warn('Failed to apply the rule for internal traces, so n8n drops one', {
				error: getErrorMessage(error),
			});
			return false;
		}
	}

	private forward(span: ReadableSpan): void {
		const { isActive, next, resource, spanAttributes } = this.options;
		if (!isActive()) return;

		next.onEnd(withResourceAndAttributes(span, resource, spanAttributes));
	}
}
