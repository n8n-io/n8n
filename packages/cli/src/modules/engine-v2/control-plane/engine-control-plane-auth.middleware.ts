import type { Logger } from '@n8n/backend-common';
import type { EngineConfig } from '@n8n/config';
import type { ActionScope, ActionTokenBinding } from '@n8n/engine';
import { InvalidActionTokenError, verifyActionToken } from '@n8n/engine';
import type { NextFunction, Request, Response } from 'express';

import { UnauthenticatedError } from '@n8n/errors';

const BEARER_PREFIX = /^bearer /i;

/** Express's `RequestHandler` may return a promise; verifying a token never does. */
type SyncRequestHandler = (req: Request, res: Response, next: NextFunction) => void;

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === 'object' && value !== null
		? (value as Record<string, unknown>)
		: undefined;
}

function readNonEmptyString(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function extractExpectedBinding(req: Request): ActionTokenBinding | undefined {
	const body = asRecord(req.body);
	const execution = asRecord(body?.execution);
	const context = asRecord(body?.context);
	const securityContext = asRecord(body?.securityContext);

	const executionId =
		readNonEmptyString(execution?.executionId) ??
		readNonEmptyString(body?.executionId) ??
		readNonEmptyString(req.header('x-n8n-execution-id'));

	const projectId =
		readNonEmptyString(context?.projectId) ??
		readNonEmptyString(securityContext?.projectId) ??
		readNonEmptyString(body?.projectId) ??
		readNonEmptyString(req.header('x-n8n-project-id'));

	if (!executionId && !projectId) return undefined;
	return {
		...(executionId ? { executionId } : {}),
		...(projectId ? { projectId } : {}),
	};
}

/**
 * Rejects a caller the shared secret does not vouch for, a caller whose
 * token was minted for another scope, and a caller whose token binding does
 * not match the request's executionId or projectId. Reads the secret per
 * request, because it is generated after this is constructed.
 */
export function createEngineControlPlaneAuthMiddleware(
	engineConfig: EngineConfig,
	logger: Logger,
	requiredScope: ActionScope,
	options?: { readonly skipBindingCheck?: boolean },
): SyncRequestHandler {
	const reject = (req: Request, res: Response, reason: string): void => {
		// Logged, never returned: an operator needs the reason, a caller must not.
		logger.warn(`Rejected ${req.method} ${req.originalUrl} - ${reason}`);
		const error = new UnauthenticatedError();
		res.status(error.httpStatusCode).json({ code: error.errorCode, message: error.message });
	};

	return (req, res, next) => {
		const header = req.header('authorization') ?? '';
		if (!BEARER_PREFIX.test(header)) {
			reject(req, res, 'no bearer token');
			return;
		}

		try {
			const expectedBinding = options?.skipBindingCheck ? undefined : extractExpectedBinding(req);
			verifyActionToken(
				engineConfig.authSecret,
				header.replace(BEARER_PREFIX, ''),
				requiredScope,
				expectedBinding,
				options,
			);
		} catch (error) {
			if (!(error instanceof InvalidActionTokenError)) throw error;
			reject(req, res, 'token rejected');
			return;
		}

		next();
	};
}
