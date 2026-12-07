import { Logger } from '@n8n/backend-common';
import { classifyRestError, RestErrorKind, serializePublicApiError } from '@n8n/backend-services';
import { isAuthenticatedRequest } from '@n8n/db';
import { Container } from '@n8n/di';
import { ErrorReporter, shouldReportError } from 'n8n-core';
import type { Request, Response } from 'express';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { sanitizeErrorDetail } from '@n8n/utils/redaction/sanitize-error-detail';
import { scrubErrorCopy } from '@n8n/utils/redaction/scrub-error';

import { getRoutePattern } from '@/utils/route-pattern';

import { setRetryAfterHeader } from '@/response-helper';

const MAX_LOGGED_MESSAGE_LENGTH = 1000;
const MAX_LOGGED_STACK_LENGTH = 4000;

function getStackFrames(error: Error): string | undefined {
	if (!error.stack) {
		return undefined;
	}
	const framesStart = error.stack.indexOf('\n    at ');
	return framesStart === -1 ? error.stack : error.stack.slice(framesStart);
}

/**
 * Runs a side effect without letting it change the response. If the side
 * effect throws, logs only the failure name.
 */
function runSafely(failureMessage: string, action: () => void): void {
	try {
		action();
	} catch (failure) {
		try {
			Container.get(Logger).error(failureMessage, { errorName: ensureError(failure).name });
		} catch {
			// The logger failed, so there is nowhere left to record the failure.
		}
	}
}

/**
 * Returns the method and the route pattern, such as `/api/v1/tags/:tagId`.
 * `getRoutePattern` also replaces parameter values in the controller prefix.
 * `route` is undefined when no route matched, because the real path can hold IDs.
 */
function getRequestContext(req: Request): { method: string; route: string | undefined } {
	const hasRoute = typeof req.route?.path === 'string';
	return { method: req.method, route: hasRoute ? getRoutePattern(req) : undefined };
}

function logServerError(res: Response, error: Error): void {
	const logger = Container.get(Logger);
	const req = res.req;

	const method = req.method;
	const route = getRequestContext(req).route ?? `${req.baseUrl}${req.path}`;
	const userId = isAuthenticatedRequest(req) ? req.user.id : undefined;
	const message = sanitizeErrorDetail(error.message, MAX_LOGGED_MESSAGE_LENGTH);
	const frames = getStackFrames(error);

	logger.error(`Public API request failed (${method} ${route}): ${error.name}: ${message}`, {
		method,
		route,
		userId,
		errorName: error.name,
		stack: frames ? sanitizeErrorDetail(frames, MAX_LOGGED_STACK_LENGTH) : undefined,
	});
}

/**
 * Sends a scrubbed copy of the error to Sentry, so no secret leaves the
 * process. The check runs on the original error, because the copy loses the
 * error class that the drop rules read. `logServerError` writes the scrubbed
 * log line, so the raw log line of `ErrorReporter` is turned off.
 */
function reportServerError(res: Response, error: Error): void {
	if (!shouldReportError(error)) return;

	// The isolated scope drops the request data, so tags identify the endpoint.
	const { method, route } = getRequestContext(res.req);
	Container.get(ErrorReporter).error(scrubErrorCopy(error), {
		shouldBeLogged: false,
		shouldIsolate: true,
		tags: { source: 'public-api', method, ...(route ? { route } : {}) },
	});
}

/**
 * Maps errors from the public API stack to HTTP responses. Used by the
 * Express error middleware in `index.ts`.
 */
export function sendPublicApiErrorResponse(res: Response, error: Error): void {
	const descriptor = classifyRestError(error);
	const isServerError =
		descriptor.kind === RestErrorKind.serverError ||
		descriptor.kind === RestErrorKind.unexpectedError ||
		(descriptor.kind === RestErrorKind.responseError && descriptor.status >= 500);

	// Logging and reporting must never change the response.
	if (isServerError) {
		runSafely('Failed to log Public API server error', () => logServerError(res, error));
		runSafely('Failed to report Public API server error', () => reportServerError(res, error));
	}

	setRetryAfterHeader(res, error);

	const { status, body } = serializePublicApiError(descriptor);
	res.status(status).json(body);
}
