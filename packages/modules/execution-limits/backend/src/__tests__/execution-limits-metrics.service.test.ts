import { EventService } from '@n8n/backend-services';
import { PrometheusMetricsConfig } from '@n8n/config';
import type { PrometheusClient } from '@n8n/decorators';
import type { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { PrometheusExecutionLimitsMetricsService } from '../execution-limits-metrics.service';

describe('PrometheusExecutionLimitsMetricsService', () => {
	const promClient = mock<PrometheusClient>();
	const metrics = new Map<string, Metric>();

	class Metric {
		observe = vi.fn();
		inc = vi.fn();
		set = vi.fn();

		constructor(opts: { name: string }) {
			metrics.set(opts.name, this);
		}
	}

	let events: EventService;
	let service: PrometheusExecutionLimitsMetricsService;
	let config: PrometheusMetricsConfig;
	const instanceSettings = mock<InstanceSettings>({ instanceType: 'main' });

	beforeEach(() => {
		metrics.clear();
		Object.assign(promClient, { Counter: Metric, Gauge: Metric, Histogram: Metric });
		Object.assign(instanceSettings, { instanceType: 'main' });
		config = new PrometheusMetricsConfig();
		config.prefix = 'n8n_';
		config.includeExecutionLimitsMetrics = true;
		events = new EventService();
		service = new PrometheusExecutionLimitsMetricsService(config, instanceSettings, events);
	});

	describe('enabled', () => {
		it.each([
			['main', true],
			['webhook', true],
			['worker', false],
		] as const)('on %s is %s when opted in', (instanceType, enabled) => {
			Object.assign(instanceSettings, { instanceType });
			expect(service.enabled).toBe(enabled);
		});

		it('is false when not opted in', () => {
			config.includeExecutionLimitsMetrics = false;
			expect(service.enabled).toBe(false);
		});
	});

	it('observes the duration of a refresh in seconds', () => {
		service.init({ app: mock(), promClient });

		events.emit('execution-limit-usage-refreshed', { durationMs: 250, queried: true });

		expect(
			metrics.get('n8n_execution_limit_usage_refresh_duration_seconds')?.observe,
		).toHaveBeenCalledExactlyOnceWith(0.25);
	});

	it('does not observe the duration of a refresh that read nothing', () => {
		service.init({ app: mock(), promClient });

		events.emit('execution-limit-usage-refreshed', { durationMs: 1, queried: false });

		expect(
			metrics.get('n8n_execution_limit_usage_refresh_duration_seconds')?.observe,
		).not.toHaveBeenCalled();
	});

	it.each([true, false])('sets the last success time when queried is %s', (queried) => {
		vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
		service.init({ app: mock(), promClient });

		events.emit('execution-limit-usage-refreshed', { durationMs: 1, queried });

		expect(
			metrics.get('n8n_execution_limit_usage_refresh_last_success_timestamp_seconds')?.set,
		).toHaveBeenCalledExactlyOnceWith(1_700_000_000);
	});

	it('counts each failed refresh', () => {
		service.init({ app: mock(), promClient });

		events.emit('execution-limit-usage-refresh-failed', {});
		events.emit('execution-limit-usage-refresh-failed', {});

		expect(
			metrics.get('n8n_execution_limit_usage_refresh_failures_total')?.inc,
		).toHaveBeenCalledTimes(2);
	});
});
