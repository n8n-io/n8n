import type { NextFunction, Request, RequestHandler, Response } from 'express';

import type { DegradedBootState } from '@/degraded-boot.state';

/**
 * Express middleware enforcing fail-closed degraded-mode boot.
 *
 * When `state.isDegraded` is true:
 * - `/healthz/readiness` returns 503 with the degraded reason so load balancers
 *   remove the node from traffic while `/healthz` stays 200 for liveness.
 * - Allowed admin and license recovery routes pass through.
 * - All workflow intake, webhook triggers, and other routes fail closed with 503.
 */
export function createDegradedModeMiddleware(
	state: DegradedBootState,
	retryAfterSeconds = 30,
): RequestHandler {
	return (req: Request, res: Response, next: NextFunction): void => {
		if (!state.isDegraded) {
			next();
			return;
		}

		const pathname = req.path;
		const snap = state.snapshot();

		if (pathname === '/healthz/readiness') {
			res.setHeader('Retry-After', String(retryAfterSeconds));
			res.status(503).json({
				status: 'degraded',
				code: 'DEGRADED_MODE',
				reason: snap.reason,
				enteredAt: snap.enteredAt,
			});
			return;
		}

		if (state.isRouteAllowed(pathname)) {
			next();
			return;
		}

		res.setHeader('Retry-After', String(retryAfterSeconds));
		res.status(503).json({
			error: 'service_unavailable',
			code: 'DEGRADED_MODE',
			reason: snap.reason ?? 'LICENSE_UNAVAILABLE',
			message:
				'Instance is running in degraded boot mode; only health and license recovery routes are available.',
		});
	};
}
