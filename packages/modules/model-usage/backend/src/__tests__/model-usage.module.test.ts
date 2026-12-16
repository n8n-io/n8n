import { ModuleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';

import { ModelUsageModule } from '../model-usage.module';

describe('ModelUsageModule', () => {
	const entry = Container.get(ModuleMetadata).get('model-usage');

	it('registers the module entrypoint', () => {
		expect(entry?.class).toBe(ModelUsageModule);
	});

	it('runs on main and workers, not on webhook processes', () => {
		expect(entry?.instanceTypes).toEqual(['main', 'worker']);
	});

	it('registers the model usage entity', async () => {
		const { ModelUsageEntity } = await import('../database/entities/model-usage.entity.js');

		await expect(new ModelUsageModule().entities()).resolves.toEqual([ModelUsageEntity]);
	});

	it('registers the pruning task, also with capture off', async () => {
		const { ModelUsagePruningTask } = await import('../model-usage-pruning.task.js');

		await expect(new ModelUsageModule().systemTasks()).resolves.toEqual([ModelUsagePruningTask]);
	});
});
