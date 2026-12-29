export {
	Tracing,
	SpanStatus,
	type Tracer,
	type StartSpanOpts,
	type Span,
} from './tracing/tracing';
export { SentryTracing } from './tracing/sentry-tracing';
export {
	buildBeforeSendTransaction,
	buildTracesSampler,
	shouldIgnoreIncomingRequest,
	shouldIgnoreOutgoingRequest,
	DEFAULT_SLOW_SPAN_THRESHOLD_MS,
	REPLACED_TRANSACTION_ATTRIBUTE,
} from './tracing/span-sampling';
