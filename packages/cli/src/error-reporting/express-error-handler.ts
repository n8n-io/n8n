import { isRecord } from '@n8n/utils/is-record';
import type express from 'express';

function parseStatusCode(value: unknown): number | undefined {
	if (typeof value === 'number') {
		return Number.isFinite(value) ? value : undefined;
	}
	if (typeof value === 'string') {
		const parsed = Number.parseInt(value, 10);
		return Number.isFinite(parsed) ? parsed : undefined;
	}
	return undefined;
}

export function getExpressErrorStatusCode(error: unknown): number {
	if (isRecord(error)) {
		const outputStatusCode = isRecord(error.output) ? error.output.statusCode : undefined;
		const status =
			parseStatusCode(error.httpStatusCode) ??
			parseStatusCode(error.status) ??
			parseStatusCode(error.statusCode) ??
			parseStatusCode(error.status_code) ??
			parseStatusCode(outputStatusCode);
		if (status !== undefined) {
			return status;
		}
	}

	return 500;
}

export function shouldHandleExpressError(error: unknown): boolean {
	return getExpressErrorStatusCode(error) >= 500;
}

/**
 * Registers Sentry's Express error middleware with a `>= 500` status filter.
 * Call this after all middlewares and routes so Express routes unhandled errors
 * here, while excluding 4xx middleware errors (such as `bodyParser` 422s)
 * before Sentry captures them.
 */
export async function setupSentryExpressErrorHandler(app: express.Application): Promise<void> {
	const { expressErrorHandler } = await import('@sentry/node');
	// oxlint-disable-next-line typescript/no-deprecated -- Express tracing integration is only active when tracesSampleRate > 0.
	const sentryErrorHandler = expressErrorHandler();

	const filteredErrorHandler: express.ErrorRequestHandler = (error, req, res, next) => {
		if (!shouldHandleExpressError(error)) {
			next(error);
			return;
		}

		sentryErrorHandler(error, req, res, next);
	};

	app.use(filteredErrorHandler);
}
