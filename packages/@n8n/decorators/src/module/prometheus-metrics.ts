import type { Constructable } from '@n8n/di';
import type express from 'express';

export type PrometheusClient = typeof import('prom-client');

/** Contract for a Prometheus metrics collector that can be conditionally initialized. */
export interface PrometheusMetricsCollector {
	get enabled(): boolean;
	/** Use this client to create metrics in the registry that the CLI exposes. */
	init(app: express.Application, client: PrometheusClient): void;
}

export type PrometheusMetricsCollectorClass = Constructable<PrometheusMetricsCollector>;
