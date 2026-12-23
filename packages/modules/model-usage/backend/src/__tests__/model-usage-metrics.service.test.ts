import { EventService } from '@n8n/backend-services';
import { PrometheusMetricsConfig } from '@n8n/config';
import type { PrometheusClient } from '@n8n/decorators';
import { mock } from 'vitest-mock-extended';

import { PrometheusModelUsageMetricsService } from '../model-usage-metrics.service';
import { ModelUsageConfig } from '../model-usage.config';

describe('PrometheusModelUsageMetricsService', () => {
	let events: EventService;
	const metrics = new Map<string, Counter>();

	class Counter {
		inc = vi.fn();

		constructor(opts: { name: string }) {
			metrics.set(opts.name, this);
		}
	}

	const counter = (name: string) => metrics.get(`n8n_${name}`)?.inc;

	beforeEach(() => {
		metrics.clear();
		events = new EventService();
		const service = new PrometheusModelUsageMetricsService(
			new PrometheusMetricsConfig(),
			events,
			new ModelUsageConfig(),
		);
		const promClient = Object.assign(mock<PrometheusClient>(), { Counter });
		service.init({ app: mock(), promClient });
	});

	it('counts each captured call by its caller and its capture point', () => {
		events.emit('model-usage-call-captured', { callerType: 'node', capturedBy: 'langchain' });
		events.emit('model-usage-call-captured', { callerType: 'agent', capturedBy: 'http' });

		expect(counter('model_usage_calls_captured_total')?.mock.calls).toEqual([
			[{ caller_type: 'node', captured_by: 'langchain' }],
			[{ caller_type: 'agent', captured_by: 'http' }],
		]);
	});

	it('counts the written rows and the rows without a price', () => {
		events.emit('model-usage-rows-written', { count: 3, unpriced: 2 });

		expect(counter('model_usage_rows_written_total')).toHaveBeenCalledExactlyOnceWith(3);
		expect(counter('model_usage_rows_unpriced_total')).toHaveBeenCalledExactlyOnceWith(2);
	});

	it('does not count unpriced rows when every written row has a price', () => {
		events.emit('model-usage-rows-written', { count: 3, unpriced: 0 });

		expect(counter('model_usage_rows_unpriced_total')).not.toHaveBeenCalled();
	});

	it('counts each failed write', () => {
		events.emit('model-usage-write-failed', {});
		events.emit('model-usage-write-failed', {});

		expect(counter('model_usage_write_failures_total')).toHaveBeenCalledTimes(2);
	});

	it('counts the dropped records by their reason', () => {
		events.emit('model-usage-records-dropped', { reason: 'buffer_full' });
		events.emit('model-usage-records-dropped', { reason: 'unstorable' });

		expect(counter('model_usage_records_dropped_total')?.mock.calls).toEqual([
			[{ reason: 'buffer_full' }],
			[{ reason: 'unstorable' }],
		]);
	});
});
