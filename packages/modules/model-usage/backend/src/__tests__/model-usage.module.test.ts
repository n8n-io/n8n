import { getModelUsageSink, setModelUsageSink } from '@n8n/ai-utilities/model-usage';
import { ModuleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';

import { ModelUsageCollector } from '../model-usage-collector.service';
import { ModelUsageConfig } from '../model-usage.config';
import { ModelUsageModule } from '../model-usage.module';
import { ModelUsagePricing } from '../pricing/model-usage-pricing.service';

describe('ModelUsageModule', () => {
	const entry = Container.get(ModuleMetadata).get('model-usage');
	const collector = {
		start: vi.fn(),
		shutdown: vi.fn(),
		write: vi.fn(),
		countCallWithoutUsage: vi.fn(),
	};
	const pricing = { startLoading: vi.fn() };

	beforeEach(() => {
		vi.clearAllMocks();
		setModelUsageSink(undefined);
		Container.set(ModelUsageCollector, collector as unknown as ModelUsageCollector);
		Container.set(ModelUsagePricing, pricing as unknown as ModelUsagePricing);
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

	it('registers the model usage entity', async () => {
		const { ModelUsageEntity } = await import('../database/entities/model-usage.entity.js');

		await expect(new ModelUsageModule().entities()).resolves.toEqual([ModelUsageEntity]);
	});

	it('starts the collector and makes it the sink of model calls when capture is on', async () => {
		await moduleWithCapture(true);

		expect(collector.start).toHaveBeenCalledTimes(1);
		expect(getModelUsageSink()).toBe(collector);
	});

	it('starts loading the prices when capture is on, so the first calls get a cost', async () => {
		await moduleWithCapture(true);

		expect(pricing.startLoading).toHaveBeenCalledTimes(1);
	});

	it('sets up nothing when capture is off', async () => {
		const module = await moduleWithCapture(false);
		await module.shutdown();

		expect(collector.start).not.toHaveBeenCalled();
		expect(collector.shutdown).not.toHaveBeenCalled();
		expect(pricing.startLoading).not.toHaveBeenCalled();
		expect(getModelUsageSink()).toBeUndefined();
	});

	it('gives model nodes the collector as their sink, and inspects node requests into it, when capture is on', async () => {
		const module = await moduleWithCapture(true);
		const hooks = (await module.context()) as {
			sink: unknown;
			inspectRequest: (request: unknown) => { onResponse(body: unknown): void } | undefined;
		};

		expect(hooks.sink).toBe(collector);
		hooks
			.inspectRequest({
				context: { callerType: 'node' },
				url: 'https://api.openai.com/v1/chat/completions',
				requestBody: { model: 'gpt-4o', messages: [] },
				credentialTypes: [],
			})
			?.onResponse({ id: 'chatcmpl-1', usage: { prompt_tokens: 3, completion_tokens: 2 } });
		expect(collector.write).toHaveBeenCalledWith(
			expect.objectContaining({ capturedBy: 'http', inputTokens: 3, outputTokens: 2 }),
		);
	});

	it('gives model nodes no hooks when capture is off', async () => {
		const module = await moduleWithCapture(false);

		await expect(module.context()).resolves.toEqual({});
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
