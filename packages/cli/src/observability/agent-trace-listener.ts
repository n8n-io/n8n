import { isSpanContextValid, type Span, type SpanContext, type Tracer } from '@opentelemetry/api';
import { AsyncLocalStorage } from 'node:async_hooks';

type AgentTraceListener = (spanContext: SpanContext) => void;

const storage = new AsyncLocalStorage<AgentTraceListener>();

/** Tells `listener` about the root span of the first agent run that starts inside `work`. */
export function listenToAgentTrace<T>(listener: AgentTraceListener, work: () => T): T {
	let heard = false;
	return storage.run((spanContext) => {
		if (heard) return;
		heard = true;
		listener(spanContext);
	}, work);
}

/** Returns `tracer` itself when nobody listens. The spans are the same in both cases. */
export function withAgentTraceListener(tracer: Tracer): Tracer {
	const listener = storage.getStore();
	if (!listener) return tracer;

	const tell = (span: Span): Span => {
		const spanContext = span.spanContext();
		if (isSpanContextValid(spanContext)) listener(spanContext);
		return span;
	};
	return new Proxy(tracer, {
		get(target, property) {
			if (property === 'startSpan') {
				return (...args: Parameters<Tracer['startSpan']>) => tell(target.startSpan(...args));
			}
			if (property === 'startActiveSpan') {
				return (name: string, ...rest: unknown[]) => {
					const work = rest.pop() as (span: Span) => unknown;
					const args = [name, ...rest, (span: Span) => work(tell(span))];
					return Reflect.apply(target.startActiveSpan, target, args);
				};
			}
			const value: unknown = Reflect.get(target, property, target);
			return typeof value === 'function' ? value.bind(target) : value;
		},
	});
}
