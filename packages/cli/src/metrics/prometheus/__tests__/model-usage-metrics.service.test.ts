import type { ModuleRegistry } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import type { ModelUsageConfig } from '@n8n/backend-module-model-usage';
import { PrometheusMetricsConfig } from '@n8n/config';
import promClient from 'prom-client';
import { mock } from 'vitest-mock-extended';

import { PrometheusModelUsageMetricsService } from '../model-usage-metrics.service';

vi.mock('prom-client');

describe('PrometheusModelUsageMetricsService', () => {
	const config = mockInstance(PrometheusMetricsConfig, { prefix: 'n8n_' });
	const moduleRegistry = mock<ModuleRegistry>();
	const eventService = mock<EventService>();
	const modelUsageConfig = mock<ModelUsageConfig>({ enabled: true });
	const metrics = new Map<string, { inc: ReturnType<typeof vi.fn> }>();

	let service: PrometheusModelUsageMetricsService;

	function fakeCounter() {
		return class {
			inc = vi.fn();
			constructor(opts: { name: string }) {
				metrics.set(opts.name, this);
			}
		};
	}

	function emit(event: string, payload: object) {
		const calls = eventService.on.mock.calls as unknown as [string, (payload: unknown) => void][];
		calls.find(([name]) => name === event)![1](payload);
	}

	const counter = (name: string) => metrics.get(`n8n_${name}`)?.inc;

	beforeEach(() => {
		vi.clearAllMocks();
		metrics.clear();
		Object.assign(config, { prefix: 'n8n_' });
		moduleRegistry.isActive.mockReturnValue(true);
		modelUsageConfig.enabled = true;
		Object.assign(promClient, { Counter: fakeCounter() });
		service = new PrometheusModelUsageMetricsService(
			config,
			moduleRegistry,
			eventService,
			modelUsageConfig,
		);
	});

	describe('enabled', () => {
		it('is true when the module is active and records calls', () => {
			expect(service.enabled).toBe(true);
			expect(moduleRegistry.isActive).toHaveBeenCalledWith('model-usage');
		});

		it('is false when the module is not active', () => {
			moduleRegistry.isActive.mockReturnValue(false);
			expect(service.enabled).toBe(false);
		});

		it('is false when the module records no calls', () => {
			modelUsageConfig.enabled = false;
			expect(service.enabled).toBe(false);
		});
	});

	it('counts each captured call by its caller and its capture point', () => {
		service.init();

		emit('model-usage-call-captured', { callerType: 'node', capturedBy: 'langchain' });
		emit('model-usage-call-captured', { callerType: 'agent', capturedBy: 'http' });

		expect(counter('model_usage_calls_captured_total')?.mock.calls).toEqual([
			[{ caller_type: 'node', captured_by: 'langchain' }],
			[{ caller_type: 'agent', captured_by: 'http' }],
		]);
	});

	it('counts the written rows and the rows without a price', () => {
		service.init();

		emit('model-usage-rows-written', { count: 3, unpriced: 2 });

		expect(counter('model_usage_rows_written_total')).toHaveBeenCalledExactlyOnceWith(3);
		expect(counter('model_usage_rows_unpriced_total')).toHaveBeenCalledExactlyOnceWith(2);
	});

	it('does not count unpriced rows when every written row has a price', () => {
		service.init();

		emit('model-usage-rows-written', { count: 3, unpriced: 0 });

		expect(counter('model_usage_rows_unpriced_total')).not.toHaveBeenCalled();
	});

	it('counts each failed write', () => {
		service.init();

		emit('model-usage-write-failed', {});
		emit('model-usage-write-failed', {});

		expect(counter('model_usage_write_failures_total')).toHaveBeenCalledTimes(2);
	});

	it('counts the dropped records by their reason', () => {
		service.init();

		emit('model-usage-records-dropped', { reason: 'buffer_full' });
		emit('model-usage-records-dropped', { reason: 'unstorable' });

		expect(counter('model_usage_records_dropped_total')?.mock.calls).toEqual([
			[{ reason: 'buffer_full' }],
			[{ reason: 'unstorable' }],
		]);
	});

	it('counts the model calls without usage by their API format', () => {
		service.init();

		emit('model-usage-call-without-usage', { apiFormat: 'openai' });

		expect(counter('model_usage_calls_without_usage_total')?.mock.calls).toEqual([
			[{ api_format: 'openai' }],
		]);
	});
});
