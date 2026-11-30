import type { EventService } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { PrometheusMetricsConfig } from '@n8n/config';
import type { InstanceSettings } from 'n8n-core';
import promClient from 'prom-client';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { PrometheusTriggerEventKeyMetricsService } from '../trigger-event-key-metrics.service';

vi.mock('prom-client');

describe('PrometheusTriggerEventKeyMetricsService', () => {
	const config = mockInstance(PrometheusMetricsConfig, {
		prefix: 'n8n_',
		includeTriggerEventKeyMetrics: true,
	});
	const instanceSettings = mock<InstanceSettings>({ instanceType: 'main' });
	const eventService = mock<EventService>();

	let service: PrometheusTriggerEventKeyMetricsService;
	let counterCtor: Mock;
	let counterInc: Mock;

	beforeEach(() => {
		Object.assign(config, { prefix: 'n8n_', includeTriggerEventKeyMetrics: true });
		Object.assign(instanceSettings, { instanceType: 'main' });

		service = new PrometheusTriggerEventKeyMetricsService(config, instanceSettings, eventService);

		counterCtor = vi.fn();
		counterInc = vi.fn();
		class FakeCounter {
			inc = counterInc;

			constructor(opts: { name: string }) {
				counterCtor(opts);
			}
		}
		(promClient as unknown as { Counter: unknown }).Counter = FakeCounter;
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	function getDuplicateHandler() {
		const calls = eventService.on.mock.calls as unknown as Array<
			[string, (payload: unknown) => void]
		>;
		return calls.find((c) => c[0] === 'trigger-event-key-duplicate')![1];
	}

	describe('enabled', () => {
		it('is true when opted in on a main instance', () => {
			expect(service.enabled).toBe(true);
		});

		it('is false when not opted in', () => {
			config.includeTriggerEventKeyMetrics = false;
			expect(service.enabled).toBe(false);
		});

		it('is false on a worker', () => {
			Object.assign(instanceSettings, { instanceType: 'worker' });
			expect(service.enabled).toBe(false);
		});
	});

	describe('init', () => {
		it('registers a counter labelled by outcome only', () => {
			service.init();

			expect(counterCtor).toHaveBeenCalledWith(
				expect.objectContaining({
					name: 'n8n_trigger_event_key_duplicates_total',
					labelNames: ['outcome'],
				}),
			);
		});

		it('applies a custom prefix to the metric name', () => {
			config.prefix = 'custom_';

			service.init();

			expect(counterCtor).toHaveBeenCalledWith(
				expect.objectContaining({ name: 'custom_trigger_event_key_duplicates_total' }),
			);
		});

		it('subscribes to the duplicate event', () => {
			service.init();

			expect(eventService.on).toHaveBeenCalledWith(
				'trigger-event-key-duplicate',
				expect.any(Function),
			);
		});
	});

	it.each(['succeeded', 'in-progress'] as const)('counts a %s duplicate', (outcome) => {
		service.init();

		getDuplicateHandler()({ outcome });

		expect(counterInc).toHaveBeenCalledWith({ outcome }, 1);
	});
});
