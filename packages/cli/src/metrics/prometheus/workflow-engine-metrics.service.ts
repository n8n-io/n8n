import { ModuleRegistry } from '@n8n/backend-common';
import { PrometheusMetricsConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import type { WorkflowCountByEngine } from '@n8n/db';
import { Service } from '@n8n/di';
import { WORKFLOW_ENGINE_TYPES } from 'n8n-workflow';
import promClient from 'prom-client';

import type { PrometheusMetricsCollector } from './base';
import { toGaugeValue } from './cached-metric-query';
import { DatabaseMetricQueryService } from './database-metric-query.service';

/**
 * Counts workflows by engine, so a rollout of engine v2 can be followed per
 * instance. Only a main with the `engine-v2` module active exports the gauges, so
 * the other processes never run the query. Cached with the same interval as the
 * active workflow count.
 *
 * Two gauges, not one with a scope label: the active workflows are a subset of
 * all workflows, so a sum over such a label would count them twice.
 * The `_by_engine` suffix keeps them apart from the statistics gauge `n8n_workflows`.
 */
@Service()
export class PrometheusWorkflowEngineMetricsService implements PrometheusMetricsCollector {
	constructor(
		private readonly config: PrometheusMetricsConfig,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly databaseQueries: DatabaseMetricQueryService,
	) {}

	get enabled(): boolean {
		return this.moduleRegistry.isActive('engine-v2');
	}

	init() {
		const cacheTtl = this.config.activeWorkflowCountInterval * Time.seconds.toMilliseconds;
		const query = this.databaseQueries.workflowCountByEngine(cacheTtl);

		// Both gauges read one cached query, so a scrape runs it at most once.
		const gauge = (name: string, help: string, scope: keyof WorkflowCountByEngine) =>
			new promClient.Gauge({
				name: `${this.config.prefix}${name}`,
				help,
				labelNames: ['engine'],
				async collect() {
					const counts = await query.get();
					for (const engine of WORKFLOW_ENGINE_TYPES) {
						this.set(
							{ engine },
							toGaugeValue(counts, (c) => c[scope][engine]),
						);
					}
				},
			});

		gauge('workflows_by_engine', 'Number of workflows by the engine in their settings.', 'total');
		gauge(
			'active_workflows_by_engine',
			'Number of active workflows by the engine of their active version.',
			'active',
		);
	}
}
