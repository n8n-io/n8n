import { Service } from '@n8n/di';
import promClient from 'prom-client';

@Service()
export class FirstCollector {
	readonly enabled = true;

	init() {
		new promClient.Gauge({ name: 'module_first', help: 'First module gauge' }).set(1);
	}
}

@Service()
export class SecondCollector {
	readonly enabled = true;

	init() {
		new promClient.Gauge({ name: 'module_second', help: 'Second module gauge' }).set(2);
	}
}

@Service()
export class DisabledCollector {
	readonly enabled = false;

	init() {
		throw new Error('Disabled collector must not initialize');
	}
}
