import { Service } from '@n8n/di';
import type express from 'express';
import promClient from 'prom-client';

@Service()
export class FirstCollector {
	readonly enabled = true;

	init(_app: express.Application, registry: promClient.Registry) {
		new promClient.Gauge({
			registers: [registry],
			name: 'module_first',
			help: 'First module gauge',
		}).set(1);
	}
}

@Service()
export class SecondCollector {
	readonly enabled = true;

	init(_app: express.Application, registry: promClient.Registry) {
		new promClient.Gauge({
			registers: [registry],
			name: 'module_second',
			help: 'Second module gauge',
		}).set(2);
	}
}

@Service()
export class DisabledCollector {
	readonly enabled = false;

	init() {
		throw new Error('Disabled collector must not initialize');
	}
}
