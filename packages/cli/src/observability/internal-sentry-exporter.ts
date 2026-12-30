import type { Logger } from '@n8n/backend-common';
import type { OutboundHttp } from '@n8n/backend-network';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import type { SpanExporter } from '@opentelemetry/sdk-trace-base';
import type * as SentryNode from '@sentry/node';

const OTLP_EXPORTER_ENV_PREFIX = 'OTEL_EXPORTER_OTLP_';

export function createInternalSentryExporter(
	dsn: string,
	outboundHttp: OutboundHttp,
	logger: Logger,
): SpanExporter | undefined {
	// Loaded here, so that an instance with the route off does not load the Sentry SDK at startup.
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	const sentry: typeof SentryNode = require('@sentry/node');
	const endpoint = sentry.getOtlpTracesEndpoint(dsn);
	if (!endpoint) {
		logger.warn('N8N_SENTRY_DSN is not a valid DSN, so n8n sends no internal traces to Sentry');
		return undefined;
	}

	try {
		// The exporter adds these variables to each request, also over explicit options.
		return withoutOtlpExporterEnv(
			() =>
				new OTLPTraceExporter({
					...endpoint,
					httpAgentOptions: (protocol) => createAgent(outboundHttp, protocol),
				}),
		);
	} catch (error) {
		logger.warn('Failed to set up the export of internal traces to Sentry', {
			error: getErrorMessage(error),
		});
		return undefined;
	}
}

function createAgent(outboundHttp: OutboundHttp, protocol: string) {
	const { httpAgent, httpsAgent } = outboundHttp
		.transport({ useDefaultSsrfPolicy: 'unsafe' })
		.getNodeAgent({ keepAlive: true });
	return protocol === 'http:' ? httpAgent : httpsAgent;
}

function withoutOtlpExporterEnv<T>(create: () => T): T {
	const hidden = Object.entries(process.env).filter(([name]) =>
		name.startsWith(OTLP_EXPORTER_ENV_PREFIX),
	);
	for (const [name] of hidden) delete process.env[name];

	try {
		return create();
	} finally {
		Object.assign(process.env, Object.fromEntries(hidden));
	}
}
