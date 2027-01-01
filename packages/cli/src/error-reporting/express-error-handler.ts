import { isRecord } from '@n8n/utils/is-record';
import type express from 'express';

/** Register after all middleware and routes so Express forwards their errors here. */
export async function setupSentryExpressErrorHandler(app: express.Application): Promise<void> {
	// oxlint-disable-next-line typescript/no-deprecated -- Express tracing integration is only active when tracesSampleRate > 0.
	const { expressErrorHandler } = await import('@sentry/node');
	// oxlint-disable-next-line typescript/no-deprecated -- Express tracing integration is only active when tracesSampleRate > 0.
	const sentryErrorHandler = expressErrorHandler();

	const filteredErrorHandler: express.ErrorRequestHandler = (error, req, res, next) => {
		// Sentry checks standard HTTP status fields, but not n8n's httpStatusCode.
		if (isRecord(error) && typeof error.httpStatusCode === 'number' && error.httpStatusCode < 500) {
			next(error);
			return;
		}

		sentryErrorHandler(error, req, res, next);
	};

	app.use(filteredErrorHandler);
}
