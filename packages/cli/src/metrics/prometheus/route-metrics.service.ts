import { EndpointsConfig, PrometheusMetricsConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import type express from 'express';
import promBundle from 'express-prom-bundle';
import { DateTime } from 'luxon';

import type { PrometheusMetricsCollector, PrometheusMetricsCollectorOptions } from './base';

/**
 * Instruments Express routes with `express-prom-bundle` for HTTP request duration metrics,
 * and tracks last backend activity time via `n8n_last_activity` gauge.
 */
@Service()
export class PrometheusRouteMetricsService implements PrometheusMetricsCollector {
	constructor(
		private readonly config: PrometheusMetricsConfig,
		private readonly endpointsConfig: EndpointsConfig,
	) {}

	get enabled(): boolean {
		return this.config.includeApiEndpoints;
	}

	init({ app, promClient }: PrometheusMetricsCollectorOptions) {
		const gauge = new promClient.Gauge({
			name: `${this.config.prefix}last_activity`,
			help: 'last instance activity (backend request) in Unix time (seconds).',
		});

		const recordActivity = (): void => gauge.set(DateTime.now().toUnixInteger());

		recordActivity();
		this.registerMiddleware(app, recordActivity);
	}

	private registerMiddleware(app: express.Application, recordActivity: () => void) {
		const metricsMiddleware = promBundle({
			autoregister: false,
			includeUp: false,
			includePath: this.config.includeApiPathLabel,
			includeMethod: this.config.includeApiMethodLabel,
			includeStatusCode: this.config.includeApiStatusCodeLabel,
			httpDurationMetricName: `${this.config.prefix}http_request_duration_seconds`,
		});

		app.use(
			[
				'/api/',
				`/${this.endpointsConfig.rest}/`,
				`/${this.endpointsConfig.webhook}/`,
				`/${this.endpointsConfig.webhookWaiting}/`,
				`/${this.endpointsConfig.webhookTest}/`,
				`/${this.endpointsConfig.form}/`,
				`/${this.endpointsConfig.formWaiting}/`,
				`/${this.endpointsConfig.formTest}/`,
			],
			async (req, res, next) => {
				recordActivity();
				await metricsMiddleware(req, res, next);
			},
		);

		app.use(['/mcp-server/', '/mcp-servers/'], (_req, _res, next): void => {
			recordActivity();
			next();
		});
	}
}
