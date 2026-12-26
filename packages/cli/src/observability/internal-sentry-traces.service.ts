import { Logger } from '@n8n/backend-common';
import { OutboundHttp } from '@n8n/backend-network';
import { InternalMetrics } from '@n8n/backend-services/observability';
import { SentryConfig, TracingSourcesConfig } from '@n8n/config';
import { LOWEST_SHUTDOWN_PRIORITY, OnShutdown } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import { OperationalError } from '@n8n/errors';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { raceAbort } from '@n8n/utils/race-abort';
import { SpanKind, type Attributes, type TracerProvider } from '@opentelemetry/api';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
	AlwaysOnSampler,
	BasicTracerProvider,
	type GeneralLimits,
	type SpanExporter,
	type SpanLimits,
} from '@opentelemetry/sdk-trace-base';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
import { ErrorReporter, InstanceSettings } from 'n8n-core';

import { N8N_VERSION, SENTRY_RELEASE } from '@/constants';

import { createInternalSentryExporter } from './internal-sentry-exporter';
import { InternalSentryRoute, MAX_HELD_SPANS } from './internal-sentry-route';
import { INTERNAL_SENTRY_SOURCES } from './internal-sentry-sources';
import { createSentryMetricsSink } from './sentry-metrics-sink';
import { TraceExportQueue } from './trace-export-queue';

const SHUTDOWN_FLUSH_TIMEOUT_MS = 5_000;

// All limits are explicit, so that no OTEL_* variable changes them.
const GENERAL_LIMITS: Required<GeneralLimits> = {
	attributeValueLengthLimit: Infinity,
	attributeCountLimit: 128,
};

const SPAN_LIMITS: Required<SpanLimits> = {
	...GENERAL_LIMITS,
	linkCountLimit: 128,
	eventCountLimit: 128,
	attributePerEventCountLimit: 128,
	attributePerLinkCountLimit: 128,
};

/** Sends selected traces and the metrics of n8n's own features to the Sentry project of the instance. */
@Service()
export class InternalSentryTraces {
	private provider?: BasicTracerProvider;

	constructor(
		private readonly logger: Logger,
		private readonly tracingSourcesConfig: TracingSourcesConfig,
		private readonly sentryConfig: SentryConfig,
		private readonly errorReporter: ErrorReporter,
		private readonly outboundHttp: OutboundHttp,
		private readonly internalMetrics: InternalMetrics,
	) {}

	/** The metrics go through the Sentry SDK, so they work also when OpenTelemetry is off. */
	startMetrics(): void {
		if (!this.tracingSourcesConfig.internalSentryTracesEnabled) return;
		if (!this.sentryConfig.backendDsn) return;

		this.internalMetrics.setSink(createSentryMetricsSink(this.errorReporter));
	}

	createProviders(): Map<string, TracerProvider> {
		const exporter = this.createExporter();
		if (!exporter) return new Map();

		const provider = this.createProvider(exporter);
		this.provider = provider;
		return new Map(INTERNAL_SENTRY_SOURCES.map(({ tracerName }) => [tracerName, provider]));
	}

	@OnShutdown(LOWEST_SHUTDOWN_PRIORITY)
	async shutdown(): Promise<void> {
		if (!this.provider) return;

		try {
			await raceAbort(
				this.provider.shutdown(),
				AbortSignal.timeout(SHUTDOWN_FLUSH_TIMEOUT_MS),
				() =>
					new OperationalError(
						`The export of internal traces did not finish its flush within ${SHUTDOWN_FLUSH_TIMEOUT_MS} ms`,
					),
			);
		} catch (error) {
			this.logger.warn('Failed to send the last internal traces to Sentry', {
				error: getErrorMessage(error),
			});
		}
	}

	private createExporter(): SpanExporter | undefined {
		if (!this.tracingSourcesConfig.internalSentryTracesEnabled) return undefined;

		const { backendDsn } = this.sentryConfig;
		if (!backendDsn) {
			this.logger.warn(
				'N8N_INTERNAL_SENTRY_TRACES_ENABLED is true, but N8N_SENTRY_DSN is not set, so n8n sends no internal traces to Sentry',
			);
			return undefined;
		}

		return createInternalSentryExporter(backendDsn, this.outboundHttp, this.logger);
	}

	private createProvider(exporter: SpanExporter): BasicTracerProvider {
		const resource = resourceFromAttributes({
			[ATTR_SERVICE_NAME]: 'n8n',
			[ATTR_SERVICE_VERSION]: N8N_VERSION,
		});

		return new BasicTracerProvider({
			resource,
			sampler: new AlwaysOnSampler(),
			generalLimits: GENERAL_LIMITS,
			spanLimits: SPAN_LIMITS,
			spanProcessors: [
				new InternalSentryRoute({
					sources: INTERNAL_SENTRY_SOURCES,
					// Not below the limit of held spans, so that the largest trace fits.
					queue: new TraceExportQueue(exporter, MAX_HELD_SPANS),
					isActive: () => this.errorReporter.isSentryActive(),
					// Only a request that has its own trace loses the span of the Sentry SDK.
					onTraceStart: ({ kind }) => {
						if (kind === SpanKind.SERVER) this.errorReporter.skipActiveTransaction();
					},
					spanAttributes: () => this.sentrySpanAttributes(),
					logger: this.logger,
				}),
			],
		});
	}

	// The keys that the Sentry SDK uses, and the instance ID under the name of the customer export.
	private sentrySpanAttributes(): Attributes {
		const { environment, deploymentName } = this.sentryConfig;

		return {
			'sentry.release': SENTRY_RELEASE,
			// Not injected: tracing starts before n8n is ready to create the instance settings.
			'n8n.instance.id': Container.get(InstanceSettings).instanceId,
			...(environment ? { 'sentry.environment': environment } : {}),
			...(deploymentName ? { 'server.address': deploymentName } : {}),
		};
	}
}
