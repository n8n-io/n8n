import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';
import { Container } from '@n8n/di';

// Main and workers run workflows. Webhook processes only queue executions, so they make no
// model calls to record.
@BackendModule({ name: 'model-usage', instanceTypes: ['main', 'worker'] })
export class ModelUsageModule implements ModuleInterface {
	async init() {
		const { ModelUsageConfig } = await import('./model-usage.config.js');
		// With capture off, the module sets up nothing: no sink, no request hook, no tasks.
		if (!Container.get(ModelUsageConfig).enabled) return;
	}

	async entities() {
		const { ModelUsageEntity } = await import('./database/entities/model-usage.entity.js');
		return [ModelUsageEntity];
	}
}
