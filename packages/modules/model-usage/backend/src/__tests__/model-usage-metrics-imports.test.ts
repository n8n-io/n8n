import { getModelUsageSink, setModelUsageSink } from '@n8n/ai-utilities/model-usage';
import { ModuleRegistry } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { PrometheusMetricsConfig } from '@n8n/config';
import { ModuleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';

import { ModelUsageCollector } from '../model-usage-collector.service';
import { ModelUsageConfig } from '../index';
import '../model-usage.module';

vi.mock('../model-usage-metrics.collector', () => {
	throw new Error('Unexpected import of the model usage metrics collector');
});

const metadata = Container.get(ModuleMetadata);

beforeEach(() => {
	Container.set(ModuleMetadata, metadata);
	Container.get(ModelUsageConfig).enabled = true;
	mockInstance(ModelUsageCollector);
});

afterEach(() => {
	setModelUsageSink(undefined);
	Container.reset();
});

it('starts capture without importing the collector when Prometheus is off', async () => {
	Container.get(PrometheusMetricsConfig).enable = false;
	const registry = Container.get(ModuleRegistry);
	await registry.initModules('worker', ['model-usage']);

	expect(getModelUsageSink()).toBe(Container.get(ModelUsageCollector));
});

it.each(['main', 'webhook'] as const)(
	'skips the collector during Prometheus discovery when model usage is inactive on %s',
	async (instanceType) => {
		Container.get(PrometheusMetricsConfig).enable = true;
		const registry = Container.get(ModuleRegistry);
		await registry.initModules(instanceType, instanceType === 'webhook' ? ['model-usage'] : []);

		await expect(registry.getPrometheusMetricsCollectors()).resolves.toEqual([]);
	},
);
