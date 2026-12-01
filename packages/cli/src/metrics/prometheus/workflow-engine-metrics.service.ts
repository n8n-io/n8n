import { ModuleRegistry } from '@n8n/backend-common';
import { PrometheusMetricsConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import { WORKFLOW_ENGINE_TYPES } from 'n8n-workflow';
import promClient from 'prom-client';

import type { PrometheusMetricsCollector } from './base';
import { toGaugeValue } from './cached-metric-query';
import { DatabaseMetricQueryService } from './database-metric-query.service';

const SCOPES = ['total', 'active'] as const;

/**
 * Counts workflows by engine, so a rollout of engine v2 can be followed per
 * instance. Only an instance with the `engine-v2` module exports the gauge, so
 * the other instances never run the query. Cached with the same interval as the
 * active workflow count.
 */
@Service()
export class PrometheusWorkflowEngineMetricsService implements PrometheusMetricsCollector {
	constructor(
		private readonly config: PrometheusMetricsConfig,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly databaseQueries: DatabaseMetricQueryService,
	) {}

	get enabled(): boolean {
		return this.moduleRegistry.eligibleModules.includes('engine-v2');
	}

	init() {
		const cacheTtl = this.config.activeWorkflowCountInterval * Time.seconds.toMilliseconds;
		const query = this.databaseQueries.workflowCountByEngine(cacheTtl);

		new promClient.Gauge({
			name: `${this.config.prefix}workflow_count`,
			help: 'Number of workflows by engine. scope="total" counts every workflow by the engine in its settings. scope="active" counts active workflows by the engine of the active version.',
			labelNames: ['engine', 'scope'],
			async collect() {
				const counts = await query.get();
				for (const scope of SCOPES) {
					for (const engine of WORKFLOW_ENGINE_TYPES) {
						this.set(
							{ engine, scope },
							toGaugeValue(counts, (c) => c[scope][engine]),
						);
					}
				}
			},
		});
	}
}
