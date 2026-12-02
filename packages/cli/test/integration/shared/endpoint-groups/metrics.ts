import { Container } from '@n8n/di';
import type { EndpointGroupLoader } from '../types';

export const metricsEndpoints: EndpointGroupLoader = async ({ app }) => {
	// CacheService must be initialized before PrometheusMetricsService
	// because cache-metrics.service calls isRedis() during init, which
	// reads this.cache.kind — only set after CacheService.init() resolves.
	const { CacheService } = await import('@n8n/backend-services');
	await Container.get(CacheService).init();
	const { PrometheusMetricsService } = await import('@/metrics/prometheus/index.js');
	Container.get(PrometheusMetricsService).init(app);
};
