import { inDevelopment, Logger } from '@n8n/backend-common';
import {
	classifyRestError,
	isResponseError,
	serializeInternalRestError,
} from '@n8n/backend-services';
import { isUniqueConstraintError, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { type ReportingOptions } from '@n8n/errors';
import type { Request, Response } from 'express';
import { ErrorReporter } from 'n8n-core';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { FORM_TRIGGER_PATH_IDENTIFIER, NodeApiError } from 'n8n-workflow';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import picocolors from 'picocolors';

import { isPolicyRefusal } from './policy/policy-violation.error';
import { applySandboxCSP } from './webhooks/webhook-response-headers';

type HasRetryAfter = { retryAfterSeconds(): number | undefined };

function hasRetryAfter(error: Error): error is Error & HasRetryAfter {
	return 'retryAfterSeconds' in error && typeof error.retryAfterSeconds === 'function';
}

export function setRetryAfterHeader(res: Response, error: Error): void {
	if (res.headersSent || !hasRetryAfter(error)) return;

	const seconds = error.retryAfterSeconds();
	if (seconds !== undefined) res.setHeader('Retry-After', String(seconds));
}

/**
 * Sends `stream` as the body of `res` and destroys `stream` however the call ends.
 *
 * Resolves when the body is sent or the client disconnected. Rejects with the stream
 * error when the stream fails or ends early. A failure before the first chunk leaves
 * the headers unsent, so the caller can still send an error response. A later failure
 * destroys `res`, so the client sees an incomplete download instead of waiting.
 *
 * @param setHeaders Sets the status and headers. Runs after the first chunk is read.
 */
export async function sendStreamToResponse(
	res: Response,
	stream: Readable,
	setHeaders?: () => void,
): Promise<void> {
	if (res.destroyed) {
		stream.destroy();
		return;
	}

	// Runs before pipeline's own listener, so the stream is still open when the client left first.
	// A stream that was read to the end is destroyed too (autoDestroy), but that is not a failure.
	let clientDisconnected = false;
	const onClose = () => {
		clientDisconnected = !res.writableFinished && (stream.readableEnded || !stream.destroyed);
		stream.destroy();
	};
	res.once('close', onClose);

	try {
		const chunks = stream[Symbol.asyncIterator]();
		const first = await chunks.next();

		setHeaders?.();

		async function* body() {
			if (!first.done) yield first.value;
			yield* { [Symbol.asyncIterator]: () => chunks };
		}
		await pipeline(Readable.from(body()), res);
	} catch (error) {
		if (clientDisconnected) return;
		// pipeline can reject with the response's premature close instead of the stream's own error.
		throw stream.errored ?? error;
	} finally {
		res.off('close', onClose);
		stream.destroy();
	}
}

export function sendSuccessResponse(
	res: Response,
	data: unknown,
	raw?: boolean,
	responseCode?: number,
	responseHeader?: object,
) {
	if (responseCode !== undefined) {
		res.status(responseCode);
	}

	if (responseHeader) {
		res.header(responseHeader);
	}

	if (data instanceof Readable) {
		void sendStreamToResponse(res, data).catch((e: unknown) => {
			const error = ensureError(e);
			reportError(error);
			sendErrorResponse(res, error);
		});
		return;
	}

	if (raw === true) {
		if (typeof data === 'string') {
			res.send(data);
		} else {
			res.json(data);
		}
	} else {
		res.json({
			data,
		});
	}
}

export function sendErrorResponse(res: Response, error: Error) {
	if (res.headersSent) {
		// Part of the body is already sent. Destroying the response tells the client it is incomplete.
		res.destroy();
		return;
	}

	if (isResponseError(error)) {
		if (inDevelopment) {
			Container.get(Logger).error(picocolors.red([error.httpStatusCode, error.message].join(' ')));
		}

		//render custom 404 page for form triggers
		const { originalUrl } = res.req;
		if (error.errorCode === 404 && originalUrl) {
			const basePath = originalUrl.split('/')[1];
			const isLegacyFormTrigger = originalUrl.includes(FORM_TRIGGER_PATH_IDENTIFIER);
			const isFormTrigger = basePath.includes('form');

			if (isFormTrigger || isLegacyFormTrigger) {
				const isTestWebhook = basePath.includes('test');
				res.status(404);
				// The setting of the route decides: a webhook path can look like a form path.
				applySandboxCSP(res, 'form');
				return res.render('form-trigger-404', { isTestWebhook });
			}
		}

		if (error.errorCode === 409 && originalUrl && originalUrl.includes('form-waiting')) {
			//codes other than 200  breaks redirection to form-waiting page from form trigger
			//render form page instead of json
			applySandboxCSP(res, 'form');
			return res.render('form-trigger-409', {
				message: error.message,
			});
		}
	}

	const descriptor = classifyRestError(error);
	const { status, body: response } = serializeInternalRestError(descriptor);

	if (error instanceof NodeApiError) {
		if (inDevelopment) {
			Container.get(Logger).error([picocolors.red(error.name), error.message].join(' '));
		}

		Object.assign(response, error);
	}

	if (error.stack && inDevelopment) {
		response.stacktrace = error.stack;
	}

	setRetryAfterHeader(res, error);

	// res.json() does not override a Content-Type set earlier; force JSON here.
	res.setHeader('Content-Type', 'application/json');
	res.status(status).json(response);
}

// Re-exported from `@n8n/db` so existing `@/response-helper` importers keep working.
export { isUniqueConstraintError };

export function reportError(error: Error, options?: ReportingOptions) {
	if (isPolicyRefusal(error)) return;

	if (!isResponseError(error) || error.httpStatusCode >= 500) {
		Container.get(ErrorReporter).error(error, options);
	}
}

/**
 * A helper function which does not just allow to return Promises it also makes sure that
 * all the responses have the same format
 *
 *
 * @param {(req: Request, res: Response) => Promise<any>} processFunction The actual function to process the request
 */

export function send<T, R extends Request, S extends Response>(
	processFunction: (req: R, res: S) => Promise<T>,
	raw = false,
) {
	return async (req: R, res: S): Promise<void> => {
		try {
			const data = await processFunction(req, res);

			if (!res.headersSent) sendSuccessResponse(res, data, raw);
		} catch (e) {
			const error = ensureError(e);
			const user = (req as Request & { user?: User }).user;
			reportError(error, {
				extra: {
					method: req.method,
					path: req.path,
					user: user ? { id: user.id } : undefined,
				},
			});

			if (isUniqueConstraintError(error)) {
				error.message = 'There is already an entry with this name';
			}

			sendErrorResponse(res, error);
		}
	};
}
