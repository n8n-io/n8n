import { EventService } from '@n8n/backend-services';
import { PrometheusMetricsConfig } from '@n8n/config';
import type {
	PrometheusMetricsCollector,
	PrometheusMetricsCollectorOptions,
} from '@n8n/decorators';
import { Service } from '@n8n/di';

import { ModelUsageConfig } from './model-usage.config';

/**
 * Health of model usage capture: the model calls that reach the collector, and what happens to
 * them on their way to the database. Each main and each worker counts its own calls.
 */
@Service()
export class PrometheusModelUsageMetricsService implements PrometheusMetricsCollector {
	constructor(
		private readonly config: PrometheusMetricsConfig,
		private readonly eventService: EventService,
		private readonly modelUsageConfig: ModelUsageConfig,
	) {}

	/** With capture off, zero counters would look like healthy capture without traffic. */
	get enabled(): boolean {
		return this.modelUsageConfig.enabled;
	}

	init({ promClient }: PrometheusMetricsCollectorOptions) {
		const prefix = this.config.prefix;

		const callsCaptured = new promClient.Counter({
			name: `${prefix}model_usage_calls_captured_total`,
			help: 'Total number of model calls that reached the model usage collector.',
			labelNames: ['caller_type', 'captured_by'],
		});

		const rowsWritten = new promClient.Counter({
			name: `${prefix}model_usage_rows_written_total`,
			help: 'Total number of model usage rows sent to the database, including duplicates that the insert skips.',
		});

		const rowsUnpriced = new promClient.Counter({
			name: `${prefix}model_usage_rows_unpriced_total`,
			help: 'Total number of model usage rows written without an estimated cost.',
		});

		const writeFailures = new promClient.Counter({
			name: `${prefix}model_usage_write_failures_total`,
			help: 'Total number of failed writes of model usage rows. The rows are written again later.',
		});

		const recordsDropped = new promClient.Counter({
			name: `${prefix}model_usage_records_dropped_total`,
			help: 'Total number of model usage records that are never stored.',
			labelNames: ['reason'],
		});

		this.eventService.on('model-usage-call-captured', ({ callerType, capturedBy }) => {
			callsCaptured.inc({ caller_type: callerType, captured_by: capturedBy });
		});

		this.eventService.on('model-usage-rows-written', ({ count, unpriced }) => {
			rowsWritten.inc(count);
			if (unpriced > 0) rowsUnpriced.inc(unpriced);
		});

		this.eventService.on('model-usage-write-failed', () => {
			writeFailures.inc();
		});

		this.eventService.on('model-usage-records-dropped', ({ reason }) => {
			recordsDropped.inc({ reason });
		});
	}
}
