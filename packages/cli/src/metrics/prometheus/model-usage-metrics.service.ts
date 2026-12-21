import { ModuleRegistry } from '@n8n/backend-common';
import { ModelUsageConfig } from '@n8n/backend-module-model-usage';
import { EventService } from '@n8n/backend-services';
import { PrometheusMetricsConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import promClient from 'prom-client';

import type { PrometheusMetricsCollector } from './base';

/**
 * Health of model usage capture: the model calls that reach the collector, and what happens to
 * them on their way to the database. Each main and each worker counts its own calls.
 */
@Service()
export class PrometheusModelUsageMetricsService implements PrometheusMetricsCollector {
	constructor(
		private readonly config: PrometheusMetricsConfig,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly eventService: EventService,
		private readonly modelUsageConfig: ModelUsageConfig,
	) {}

	/**
	 * On with Prometheus metrics (`N8N_METRICS`) when the module records calls, as its init does.
	 * Counters of capture that is off would read as healthy capture without traffic.
	 */
	get enabled(): boolean {
		return this.moduleRegistry.isActive('model-usage') && this.modelUsageConfig.enabled;
	}

	init() {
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

		const callsWithoutUsage = new promClient.Counter({
			name: `${prefix}model_usage_calls_without_usage_total`,
			help: 'Total number of node HTTP requests that were model calls, but whose response held no usage. These calls are not recorded.',
			labelNames: ['api_format'],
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

		this.eventService.on('model-usage-call-without-usage', ({ apiFormat }) => {
			callsWithoutUsage.inc({ api_format: apiFormat });
		});
	}
}
