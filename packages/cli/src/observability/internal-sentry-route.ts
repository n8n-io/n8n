import type { Logger } from '@n8n/backend-common';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { trace, type Attributes, type Context } from '@opentelemetry/api';
import type { Resource } from '@opentelemetry/resources';
import type { ReadableSpan, Span, SpanProcessor } from '@opentelemetry/sdk-trace-base';

import { withResourceAndAttributes } from './span-resource';

export const MAX_HELD_SPANS = 10_000;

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
	spanCount: number;
	state: 'held' | 'kept' | 'dropped';
};

/**
 * Holds the spans of a trace until its root ends, then sends or drops the trace as a whole.
 */
export class InternalSentryRoute implements SpanProcessor {
	private readonly traceOfSpan = new WeakMap<object, HeldTrace>();

	private readonly heldTraces = new Set<HeldTrace>();

	private heldSpanCount = 0;

	private hasWarnedAboutHeldSpans = false;

	constructor(private readonly options: InternalSentryRouteOptions) {}

	onStart(span: Span, parentContext: Context): void {
		const source = this.options.sources.find(
			({ tracerName }) => tracerName === span.instrumentationScope.name,
		);
		if (!source || !this.options.isActive()) return;

		const parent = trace.getSpan(parentContext);
		const held = (parent && this.traceOfSpan.get(parent)) ?? this.openTrace(source, span);
		this.traceOfSpan.set(span, held);
		if (held.state === 'held') this.count(held);
	}

	// A span keeps its trace after it ends, so that a later child joins the same trace.
	onEnd(span: ReadableSpan): void {
		const held = this.traceOfSpan.get(span);
		if (!held || held.state === 'dropped') return;
		if (held.state === 'kept') return this.forward(span);
		if (span === held.root) return this.decide(held);
		held.spans.push(span);
	}

	async forceFlush(): Promise<void> {
		await this.options.next.forceFlush();
	}

	async shutdown(): Promise<void> {
		for (const held of this.heldTraces) this.drop(held);
		await this.options.next.shutdown();
	}

	private openTrace(source: InternalSentrySource, root: ReadableSpan): HeldTrace {
		const held: HeldTrace = { source, root, spans: [], spanCount: 0, state: 'held' };
		this.heldTraces.add(held);
		return held;
	}

	private count(held: HeldTrace): void {
		held.spanCount++;
		this.heldSpanCount++;
		while (this.heldSpanCount > MAX_HELD_SPANS) this.dropOldestTrace();
	}

	private dropOldestTrace(): void {
		const [oldest] = this.heldTraces;
		this.drop(oldest);
		if (this.hasWarnedAboutHeldSpans) return;

		this.hasWarnedAboutHeldSpans = true;
		this.options.logger.warn(
			`More than ${MAX_HELD_SPANS} spans of internal traces are open, so n8n drops the oldest traces`,
		);
	}

	private drop(held: HeldTrace): void {
		held.state = 'dropped';
		this.release(held);
	}

	private release(held: HeldTrace): void {
		if (!this.heldTraces.delete(held)) return;

		this.heldSpanCount -= held.spanCount;
		held.spans = [];
	}

	private decide(held: HeldTrace): void {
		const spans = [...held.spans, held.root];
		held.state = this.keepsTrace(held, spans) ? 'kept' : 'dropped';
		this.release(held);
		if (held.state !== 'kept') return;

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
