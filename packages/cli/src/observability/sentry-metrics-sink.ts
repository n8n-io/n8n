import type { InternalMetricsSink } from '@n8n/backend-services/observability';
import { isSpanContextValid, type SpanContext } from '@opentelemetry/api';
import type * as SentryNode from '@sentry/node';
import type { ErrorReporter } from 'n8n-core';

/**
 * Sends metrics through the Sentry SDK, because Sentry does not accept metrics over OTLP. The SDK
 * adds the release, the environment and the instance name, and sends in the background.
 */
export function createSentryMetricsSink(
	errorReporter: Pick<ErrorReporter, 'isSentryActive'>,
): InternalMetricsSink {
	// Loaded here, so that an instance with the route off does not load the Sentry SDK at startup.
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	const sentry: typeof SentryNode = require('@sentry/node');

	/** Without this scope, the SDK links the metric to its own request span, which n8n does not send. */
	const scopeOf = ({ traceId }: SpanContext) => {
		const scope = new sentry.Scope();
		scope.setClient(sentry.getClient());
		scope.setPropagationContext({ traceId, sampleRand: Math.random() });
		return scope;
	};

	return {
		distribution(name, value, { unit, attributes, spanContext }) {
			if (!errorReporter.isSentryActive()) return;
			// The context is not valid while tracing is off.
			const scope =
				spanContext && isSpanContextValid(spanContext) ? scopeOf(spanContext) : undefined;
			sentry.metrics.distribution(name, value, { unit, attributes, scope });
		},
		count(name, { attributes }) {
			if (!errorReporter.isSentryActive()) return;
			sentry.metrics.count(name, 1, { attributes });
		},
	};
}
