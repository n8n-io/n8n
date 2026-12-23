import type { Constructable } from '@n8n/di';
import type express from 'express';

export type PrometheusClient = typeof import('prom-client');

export interface PrometheusMetricsCollectorOptions {
	app: express.Application;
	/** Use this client to create metrics in the registry that the CLI exposes. */
	promClient: PrometheusClient;
}

/** Contract for a Prometheus metrics collector that can be conditionally initialized. */
export interface PrometheusMetricsCollector {
	get enabled(): boolean;
	init(options: PrometheusMetricsCollectorOptions): void;
}

export type PrometheusMetricsCollectorClass = Constructable<PrometheusMetricsCollector>;
