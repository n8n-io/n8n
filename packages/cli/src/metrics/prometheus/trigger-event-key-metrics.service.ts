import { EventService } from '@n8n/backend-services';
import { PrometheusMetricsConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import promClient from 'prom-client';

import type { PrometheusMetricsCollector } from './base';

@Service()
export class PrometheusTriggerEventKeyMetricsService implements PrometheusMetricsCollector {
	constructor(
		private readonly config: PrometheusMetricsConfig,
		private readonly instanceSettings: InstanceSettings,
		private readonly eventService: EventService,
	) {}

	get enabled(): boolean {
		return (
			this.config.includeTriggerEventKeyMetrics && this.instanceSettings.instanceType === 'main'
		);
	}

	init() {
		const duplicates = new promClient.Counter({
			name: `${this.config.prefix}trigger_event_key_duplicates_total`,
			help: 'Total number of trigger events skipped as duplicates, by outcome of the original event.',
			labelNames: ['outcome'],
		});

		this.eventService.on('trigger-event-key-duplicate', ({ outcome }) => {
			duplicates.inc({ outcome }, 1);
		});
	}
}
