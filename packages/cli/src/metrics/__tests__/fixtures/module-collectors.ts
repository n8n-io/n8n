import type { PrometheusClient, PrometheusMetricsCollector } from '@n8n/decorators';
import { Service } from '@n8n/di';
import type express from 'express';

@Service()
export class FirstCollector implements PrometheusMetricsCollector {
	readonly enabled = true;

	init(_app: express.Application, client: PrometheusClient) {
		new client.Gauge({
			name: 'module_first',
			help: 'First module gauge',
		}).set(1);
	}
}

@Service()
export class SecondCollector implements PrometheusMetricsCollector {
	readonly enabled = true;

	init(_app: express.Application, client: PrometheusClient) {
		new client.Gauge({
			name: 'module_second',
			help: 'Second module gauge',
		}).set(2);
	}
}

@Service()
export class DisabledCollector implements PrometheusMetricsCollector {
	readonly enabled = false;

	init() {
		throw new Error('Disabled collector must not initialize');
	}
}
