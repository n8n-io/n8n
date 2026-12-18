import type { ModuleContext, ModuleInterface } from '@n8n/decorators';
import { BackendModule, OnShutdown } from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { ModelUsageRequest } from 'n8n-core';

import type { ModelUsageCollector } from './model-usage-collector.service';

// Main and workers run workflows. Webhook processes only queue executions, so they make no
// model calls to record.
@BackendModule({ name: 'model-usage', instanceTypes: ['main', 'worker'] })
export class ModelUsageModule implements ModuleInterface {
	private collector: ModelUsageCollector | undefined;

	async init() {
		const { ModelUsageConfig } = await import('./model-usage.config.js');
		// With capture off, the module records nothing: no sink, no request hook.
		if (!Container.get(ModelUsageConfig).enabled) return;

		const { setModelUsageSink } = await import('@n8n/ai-utilities/model-usage');
		const { ModelUsageCollector } = await import('./model-usage-collector.service.js');
		this.collector = Container.get(ModelUsageCollector);
		this.collector.start();
		setModelUsageSink(this.collector);
	}

	/**
	 * The hooks of the module on `additionalData['model-usage']`: the sink of model nodes, and the
	 * inspector of the requests that nodes send. No hooks with capture off: then nodes report no calls.
	 */
	async context(): Promise<ModuleContext> {
		const { collector } = this;
		if (!collector) return {};
		const { inspectModelCall } = await import('./model-usage-request-inspector.js');
		return {
			sink: collector,
			inspectRequest: (request: ModelUsageRequest) => inspectModelCall(request, collector),
		};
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

	// Registered also with capture off, so the rows from before still go after the retention.
	async systemTasks() {
		const { ModelUsagePruningTask } = await import('./model-usage-pruning.task.js');
		return [ModelUsagePruningTask];
	}
}
