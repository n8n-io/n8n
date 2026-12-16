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

	function getHandler(eventName: string) {
		const calls = eventService.on.mock.calls as unknown as Array<
			[string, (payload: unknown) => void]
		>;
		return calls.find((c) => c[0] === eventName)![1];
	}

	it.each([
		{ include: true, instanceType: 'main', expected: true },
		{ include: false, instanceType: 'main', expected: false },
		{ include: true, instanceType: 'worker', expected: false },
	] as const)(
		'is enabled $expected when opted in is $include on a $instanceType instance',
		({ include, instanceType, expected }) => {
			Object.assign(config, { includeTriggerEventKeyMetrics: include });
			Object.assign(instanceSettings, { instanceType });

			expect(service.enabled).toBe(expected);
		},
	);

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
	});

	it.each(['succeeded', 'in-progress'] as const)('counts a %s duplicate', (outcome) => {
		service.init();

		getHandler('trigger-event-key-duplicate')({ outcome });

		expect(counterInc).toHaveBeenCalledWith({ outcome }, 1);
	});

	it('counts a claim that expired before its execution was saved', () => {
		service.init();

		getHandler('trigger-event-key-claim-expired')({});

		expect(counterCtor).toHaveBeenCalledWith(
			expect.objectContaining({ name: 'n8n_trigger_event_key_claims_expired_total' }),
		);
		expect(counterInc).toHaveBeenCalledWith(1);
	});
});
