import { ModuleRegistry } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { PrometheusMetricsConfig } from '@n8n/config';
import { ModuleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import promClient from 'prom-client';
import { mock } from 'vitest-mock-extended';

import { DurableLeaseService } from '../durable-lease.service';
import { DurableLeasesModule } from '../durable-leases.module';
import { ExpiredLeaseSessionCleanupTask } from '../expired-lease-session-cleanup.task';

const collectorImported = vi.hoisted(() => vi.fn());
vi.mock('../lease-metrics.collector.js', async (importOriginal) => {
	collectorImported();
	return await importOriginal();
});

const metadata = Container.get(ModuleMetadata);

describe('DurableLeasesModule', () => {
	let service: ReturnType<typeof mockInstance<DurableLeaseService>>;

	beforeEach(() => {
		Container.reset();
		service = mockInstance(DurableLeaseService);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		promClient.register.clear();
	});

	it('loads lease metrics only when Prometheus starts on an active module', async () => {
		mockInstance(PrometheusMetricsConfig, { includeLeaseMetrics: true, prefix: 'test_' });
		const registry = new ModuleRegistry(metadata, mock(), mock(), mock(), mock());

		await registry.initModules('worker');
		await registry.initModules('webhook');
		expect(await registry.getPrometheusMetricsCollectors()).toEqual([]);
		expect(collectorImported).not.toHaveBeenCalled();

		await registry.initModules('main');
		expect(registry.isActive('durable-leases')).toBe(true);
		expect(collectorImported).not.toHaveBeenCalled();

		const collectors = await registry.getPrometheusMetricsCollectors();
		expect(collectors).toHaveLength(1);
		expect(collectorImported).toHaveBeenCalledOnce();
		expect(collectors[0].enabled).toBe(true);
		collectors[0].init({ app: mock(), promClient });
		expect(promClient.register.getMetricsAsArray()).toHaveLength(16);
	});

	it('builds the lease service at startup', async () => {
		const get = vi.spyOn(Container, 'get');

		await new DurableLeasesModule().init();

		expect(get).toHaveBeenCalledWith(DurableLeaseService);
	});

	it('fails startup when the lease service cannot be built', async () => {
		vi.spyOn(Container, 'get').mockImplementation(() => {
			throw new UserError('invalid lease timings');
		});

		await expect(new DurableLeasesModule().init()).rejects.toThrow('invalid lease timings');
	});

	it('stops the lease service it built on shutdown', async () => {
		const module = new DurableLeasesModule();
		await module.init();

		await module.shutdown();

		expect(service.stop).toHaveBeenCalled();
	});

	it('builds no lease service on shutdown when init did not run', async () => {
		const get = vi.spyOn(Container, 'get');

		await new DurableLeasesModule().shutdown();

		expect(get).not.toHaveBeenCalled();
		expect(service.stop).not.toHaveBeenCalled();
	});

	it('returns the expired session cleanup task from systemTasks', async () => {
		await expect(new DurableLeasesModule().systemTasks()).resolves.toEqual([
			ExpiredLeaseSessionCleanupTask,
		]);
	});
});
