import type { Constructable } from '@n8n/di';
import type express from 'express';
import type { Registry } from 'prom-client';

/** Contract for a Prometheus metrics collector that can be conditionally initialized. */
export interface PrometheusMetricsCollector {
	get enabled(): boolean;
	/** Register module metrics with this registry, not the module’s default registry. */
	init(app: express.Application, registry: Registry): void;
}

export type PrometheusMetricsCollectorClass = Constructable<PrometheusMetricsCollector>;
