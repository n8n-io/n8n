import type { Request, RequestHandler } from 'express';
import { Histogram, type Registry } from 'prom-client';

import { DURATION_BUCKETS_SECONDS } from '@/metrics/prometheus/constant';

export interface EngineControlPlaneMetricsOptions {
	/** Where the control plane series register. */
	registry: Registry;
	/** `N8N_METRICS_PREFIX`. Every series is named `<prefix>engine_control_plane_<name>`. */
	prefix: string;
}

/** The path label of a request that matched no route, so an unknown path makes no series. */
const UNMATCHED_PATH = 'unmatched';

/** The path of the route that handled `req`. Express sets it once a route matches. */
function routePath(req: Request): string {
	const route: unknown = req.route;
	if (typeof route === 'object' && route !== null && 'path' in route) {
		if (typeof route.path === 'string') return route.path;
	}
	return UNMATCHED_PATH;
}

export type EngineControlPlaneMetrics = ReturnType<typeof createEngineControlPlaneMetrics>;

/**
 * The control plane server's Prometheus series. Main's route metrics cover the
 * app of the REST API only, and the control plane app listens on its own port,
 * so it times its requests itself.
 */
export function createEngineControlPlaneMetrics({
	registry,
	prefix,
}: EngineControlPlaneMetricsOptions) {
	const name = `${prefix}engine_control_plane_request_duration_seconds`;
	const requestDuration = new Histogram({
		name,
		help: 'Time the control plane takes to answer one request from a data plane, by route and status code.',
		labelNames: ['path', 'status_code'],
		buckets: DURATION_BUCKETS_SECONDS,
		registers: [registry],
	});

	const middleware: RequestHandler = (req, res, next) => {
		const started = performance.now();
		res.once('finish', () => {
			requestDuration.observe(
				{ path: routePath(req), status_code: res.statusCode },
				(performance.now() - started) / 1000,
			);
		});
		next();
	};

	return {
		/** Times every request of the app it is mounted on. Mount it before the routes. */
		middleware,

		/** Removes the series, so a later server can register them again. */
		unregister(): void {
			registry.removeSingleMetric(name);
		},
	};
}
