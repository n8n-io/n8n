import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import type express from 'express';
import promClient from 'prom-client';

import { DatabaseIndependentRoutes } from '@/services/database-independent-routes.service';

import { BUILT_IN_COLLECTORS } from './built-in-collectors';
import { METRICS_PATH } from './constant';

@Service()
export class PrometheusMetricsService {
	private initialized = false;
	private readonly logger: Logger;

	constructor(
		logger: Logger,
		private readonly databaseIndependentRoutes: DatabaseIndependentRoutes,
		private readonly moduleRegistry: ModuleRegistry,
	) {
		this.logger = logger.scoped('metrics');
	}

	async init(app: express.Application) {
		if (!this.initialized) {
			this.initialized = true;
			this.logger.debug('Initialization of prometheus metrics...');
			await this.initCollectors(app);
			this.mountMetricsEndpoint(app);
			this.logger.debug('Initialization of prometheus metrics: done.');
		} else {
			this.logger.warn('The prometheus initialization should not be called twice.');
		}
	}

	private async initCollectors(app: express.Application) {
		const collectors =
			await this.moduleRegistry.getPrometheusMetricsCollectors(BUILT_IN_COLLECTORS);
		collectors
			.filter((collector) => collector.enabled)
			.forEach((collector) => {
				this.logger.debug(
					`Initialization of prometheus metrics: init '${collector.constructor.name}'.`,
				);
				collector.init({ app, promClient });
			});
	}

	private mountMetricsEndpoint(app: express.Application) {
		this.logger.debug("Initialization of prometheus metrics: register endpoint 'metrics/'");
		app.get(METRICS_PATH, async (_req: express.Request, res: express.Response) => {
			const metrics = await promClient.register.metrics();
			res.setHeader('Content-Type', promClient.register.contentType);
			res.send(metrics).end();
		});
		this.databaseIndependentRoutes.add(METRICS_PATH);
	}
}
