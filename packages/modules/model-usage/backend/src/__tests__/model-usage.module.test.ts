import { getModelUsageSink, setModelUsageSink } from '@n8n/ai-utilities/model-usage';
import { ModuleRegistry } from '@n8n/backend-common';
import { ModuleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';

import { ModelUsageCollector } from '../model-usage-collector.service';
import { ModelUsageConfig } from '../model-usage.config';
import { ModelUsageModule } from '../model-usage.module';

describe('ModelUsageModule', () => {
	const metadata = Container.get(ModuleMetadata);
	const entry = metadata.get('model-usage');
	const collector = { start: vi.fn(), shutdown: vi.fn() };

	beforeEach(() => {
		vi.clearAllMocks();
		setModelUsageSink(undefined);
		Container.set(ModelUsageCollector, collector as unknown as ModelUsageCollector);
	});

	afterEach(() => {
		setModelUsageSink(undefined);
		Container.reset();
	});

	const moduleWithCapture = async (enabled: boolean) => {
		Container.set(ModelUsageConfig, { enabled, retentionDays: 31 });
		const module = new ModelUsageModule();
		await module.init();
		return module;
	};

	it('registers the module entrypoint', () => {
		expect(entry?.class).toBe(ModelUsageModule);
	});

	it('runs on main and workers, not on webhook processes', () => {
		expect(entry?.instanceTypes).toEqual(['main', 'worker']);
	});

	it.each([true, false])(
		'tells the frontend whether capture is on (%s) and the retention period',
		async (enabled) => {
			Container.set(ModelUsageConfig, { enabled, retentionDays: 14 });

			await expect(new ModelUsageModule().settings()).resolves.toEqual({
				enabled,
				retentionDays: 14,
			});
		},
	);

	it.each([
		['main', true],
		['main', false],
		['worker', true],
		['worker', false],
	] as const)(
		'uses the capture setting for metrics on %s (capture: %s)',
		async (instanceType, enabled) => {
			Container.set(ModuleMetadata, metadata);
			Container.set(ModelUsageConfig, { enabled, retentionDays: 31 });
			const registry = Container.get(ModuleRegistry);
			await registry.initModules(instanceType, ['model-usage']);

			const collectors = await registry.getPrometheusMetricsCollectors();
			expect(collectors).toMatchObject([{ enabled }]);
		},
	);

	it('registers the model usage entity', async () => {
		const { ModelUsageEntity } = await import('../database/entities/model-usage.entity.js');

		await expect(new ModelUsageModule().entities()).resolves.toEqual([ModelUsageEntity]);
	});

	it('starts the collector and makes it the sink of model calls when capture is on', async () => {
		await moduleWithCapture(true);

		expect(collector.start).toHaveBeenCalledTimes(1);
		expect(getModelUsageSink()).toBe(collector);
	});

	it('sets up nothing when capture is off', async () => {
		const module = await moduleWithCapture(false);
		await module.shutdown();

		expect(collector.start).not.toHaveBeenCalled();
		expect(collector.shutdown).not.toHaveBeenCalled();
		expect(getModelUsageSink()).toBeUndefined();
	});

	it('writes the buffered calls at shutdown, and keeps the sink for calls that still arrive', async () => {
		const module = await moduleWithCapture(true);

		await module.shutdown();

		expect(collector.shutdown).toHaveBeenCalledTimes(1);
		expect(getModelUsageSink()).toBe(collector);
	});

	it('registers only the pruning task with capture off', async () => {
		const { ModelUsagePruningTask } = await import('../model-usage-pruning.task.js');
		Container.set(ModelUsageConfig, { enabled: false, retentionDays: 31 });

		await expect(new ModelUsageModule().systemTasks()).resolves.toEqual([ModelUsagePruningTask]);
	});

	it('registers the pruning and the repricing tasks with capture on', async () => {
		const { ModelUsagePruningTask } = await import('../model-usage-pruning.task.js');
		const { ModelUsageRepricingTask } = await import('../model-usage-repricing.task.js');
		Container.set(ModelUsageConfig, { enabled: true, retentionDays: 31 });

		await expect(new ModelUsageModule().systemTasks()).resolves.toEqual([
			ModelUsagePruningTask,
			ModelUsageRepricingTask,
		]);
	});
});
