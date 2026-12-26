import type { InternalMetricsSink } from '@n8n/backend-services/observability';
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

	return {
		distribution(name, value, options) {
			if (!errorReporter.isSentryActive()) return;
			sentry.metrics.distribution(name, value, options);
		},
	};
}
