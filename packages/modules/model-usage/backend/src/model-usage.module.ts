import type { FrontendModuleSettings } from '@n8n/api-types';
import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule, OnShutdown } from '@n8n/decorators';
import { Container } from '@n8n/di';

import type { ModelUsageCollector } from './model-usage-collector.service';

// Main and workers run workflows. Webhook processes only queue executions, so they make no
// model calls to record.
@BackendModule({ name: 'model-usage', instanceTypes: ['main', 'worker'] })
export class ModelUsageModule implements ModuleInterface {
	private collector: ModelUsageCollector | undefined;

	async init() {
		// Also with capture off: the calls recorded before stay readable until pruning deletes them.
		// Only the main server mounts REST controllers, so workers never serve these routes.
		await import('./model-usage.controller.js');

		const { ModelUsageConfig } = await import('./model-usage.config.js');
		// With capture off, the module records nothing: no sink, no request hook.
		if (!Container.get(ModelUsageConfig).enabled) return;

		const { setModelUsageSink } = await import('@n8n/ai-utilities/model-usage');
		const { ModelUsageCollector } = await import('./model-usage-collector.service.js');
		this.collector = Container.get(ModelUsageCollector);
		this.collector.start();
		setModelUsageSink(this.collector);
	}

	/** Tells the settings page whether calls are recorded, and how far back it can read them. */
	async settings(): Promise<NonNullable<FrontendModuleSettings['model-usage']>> {
		const { ModelUsageConfig } = await import('./model-usage.config.js');
		const { enabled, retentionDays } = Container.get(ModelUsageConfig);
		return { enabled, retentionDays };
	}

	async prometheusMetrics() {
		const { PrometheusModelUsageMetricsService } = await import('./model-usage-metrics.service.js');
		return [PrometheusModelUsageMetricsService];
	}

	async entities() {
		const { ModelUsageEntity } = await import('./database/entities/model-usage.entity.js');
		return [ModelUsageEntity];
	}

	// The sink stays set: executions that still finish report calls, which are written at once.
	@OnShutdown()
	async shutdown() {
		await this.collector?.shutdown();
	}

	// Pruning runs also with capture off, so the rows from before still go after the retention.
	// Repricing runs only with capture on, so an instance that records nothing loads no prices.
	async systemTasks() {
		const { ModelUsagePruningTask } = await import('./model-usage-pruning.task.js');
		const { ModelUsageConfig } = await import('./model-usage.config.js');
		if (!Container.get(ModelUsageConfig).enabled) return [ModelUsagePruningTask];

		const { ModelUsageRepricingTask } = await import('./model-usage-repricing.task.js');
		return [ModelUsagePruningTask, ModelUsageRepricingTask];
	}
}
