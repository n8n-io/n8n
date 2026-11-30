import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { canonicalizeDegradedRoutePath, type DegradedBootState } from '@/degraded-boot.state';

const DEFAULT_RETRY_AFTER_SECONDS = 30;

/**
 * Express middleware enforcing fail-closed degraded-mode boot.
 *
 * When `state.isDegraded` is true:
 * - `/healthz/readiness` (canonicalized, case-insensitive, trailing-slash tolerant)
 *   returns 503 with the degraded reason so load balancers remove the node from
 *   traffic while `/healthz` stays 200 for liveness.
 * - Allowed admin and license recovery routes pass through after strict path
 *   canonicalization (rejecting `..` traversal and malformed encodings).
 * - All workflow intake, webhook triggers, and other routes fail closed with 503.
 */
export function createDegradedModeMiddleware(
	state: DegradedBootState,
	retryAfterSeconds = DEFAULT_RETRY_AFTER_SECONDS,
): RequestHandler {
	const safeRetryAfter =
		Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
			? Math.max(1, Math.ceil(retryAfterSeconds))
			: DEFAULT_RETRY_AFTER_SECONDS;

	return (req: Request, res: Response, next: NextFunction): void => {
		if (!state.isDegraded) {
			next();
			return;
		}

		const canonical = canonicalizeDegradedRoutePath(req.path);
		const snap = state.snapshot();

		if (canonical === '/healthz/readiness') {
			res.setHeader('Retry-After', String(safeRetryAfter));
			res.status(503).json({
				status: 'degraded',
				code: 'DEGRADED_MODE',
				reason: snap.reason,
				enteredAt: snap.enteredAt,
			});
			return;
		}

		if (canonical !== null && state.isRouteAllowed(canonical)) {
			next();
			return;
		}

		res.setHeader('Retry-After', String(safeRetryAfter));
		res.status(503).json({
			error: 'service_unavailable',
			code: 'DEGRADED_MODE',
			reason: snap.reason ?? 'LICENSE_UNAVAILABLE',
			message:
				'Instance is running in degraded boot mode; only health and license recovery routes are available.',
		});
	};
}
