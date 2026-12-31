import { ModuleRegistry } from '@n8n/backend-common';
import { CodeExecutionBackend, EventService } from '@n8n/backend-services';
import { mockLogger } from '@n8n/backend-test-utils';
import { CodeExecutionConfig, type CodeSandboxConfig, PrometheusMetricsConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import promClient from 'prom-client';
import { mock } from 'vitest-mock-extended';

import { CodeSandboxBackend } from '../code-sandbox-backend';
import { CodeSandboxModule } from '../code-sandbox.module';
import { InvalidCodeSandboxConfigError } from '../errors/invalid-code-sandbox-config.error';
import { ScopeClient } from '../scope-client';

const loadCollector = vi.hoisted(() => vi.fn());
vi.mock('../code-sandbox-metrics.collector', async (importOriginal) => {
	loadCollector();
	return await importOriginal();
});

describe('CodeSandboxModule', () => {
	afterEach(() => {
		Container.reset();
		promClient.register.clear();
	});

	function startSandbox() {
		const config = Container.get(CodeExecutionConfig);
		config.backend = 'sandbox';
		config.sandbox.url = 'https://code-sandbox.example.com';
		config.sandbox.apiKey = 'test';
		Container.set(ScopeClient, mock<ScopeClient>());
		Container.get(CodeSandboxModule).start();
	}

	async function initMetrics(registry: ModuleRegistry) {
		Container.get(PrometheusMetricsConfig).enable = true;
		const collectors = await registry.getPrometheusMetricsCollectors();
		for (const collector of collectors) {
			if (collector.enabled) collector.init({ app: mock(), promClient });
		}
	}

	it('exposes no sandbox series when the backend has not started', async () => {
		const registry = Container.get(ModuleRegistry);
		await registry.initModules('main');
		await initMetrics(registry);

		expect(await promClient.register.metrics()).not.toContain('code_sandbox_');
	});

	it('loads one collector on demand after the sandbox starts', async () => {
		const registry = Container.get(ModuleRegistry);
		Container.get(PrometheusMetricsConfig).prefix = 'test_';
		startSandbox();
		await registry.initModules('worker');
		expect(loadCollector).not.toHaveBeenCalled();

		await initMetrics(registry);
		expect(loadCollector).toHaveBeenCalledTimes(1);
		Container.get(EventService).emit('code-sandbox-task-finished', {
			outcome: 'success',
			durationMs: 100,
			phasesMs: {},
			retries: 0,
		});
		expect((await promClient.register.metrics()).split('\n')).toContain(
			'test_code_sandbox_tasks_total{outcome="success"} 1',
		);
	});

	it('sets the code sandbox backend as the code execution backend', () => {
		startSandbox();

		expect(Container.get(CodeExecutionBackend)).toBeInstanceOf(CodeSandboxBackend);
	});

	it('fails to start with an invalid config', () => {
		const config = mock<CodeSandboxConfig>({ url: '', apiKey: '', jsRuntimeVolumeUrl: '' });
		const module = new CodeSandboxModule(mockLogger(), config);
		const set = vi.spyOn(Container, 'set');

		expect(() => module.start()).toThrow(InvalidCodeSandboxConfigError);
		expect(set).not.toHaveBeenCalled();
	});
});
