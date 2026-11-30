import { EventService } from '@n8n/backend-services';
import { PrometheusMetricsConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';

import type { PrometheusMetricsCollector } from './base';

@Service()
export class PrometheusTriggerEventKeyMetricsService implements PrometheusMetricsCollector {
	constructor(
		private readonly config: PrometheusMetricsConfig,
		private readonly instanceSettings: InstanceSettings,
		_eventService: EventService,
	) {}

	get enabled(): boolean {
		return (
			this.config.includeTriggerEventKeyMetrics && this.instanceSettings.instanceType === 'main'
		);
	}

	init() {}
}
