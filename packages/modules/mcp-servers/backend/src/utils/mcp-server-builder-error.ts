import {
	BadRequestError,
	ConflictError,
	ForbiddenError,
	NotFoundError,
	UnprocessableRequestError,
} from '@n8n/errors';

import type { McpServerBuilderErrorReason } from './mcp-server-events';

/**
 * Maps a thrown error to a bounded reason and its class name. Never reads the error message or
 * converts non-Error values to strings, because those can contain user text.
 */
export function classifyMcpServerBuilderError(error: unknown): {
	errorReason: McpServerBuilderErrorReason;
	errorName: string;
} {
	const errorName = error instanceof Error ? error.constructor.name || 'Error' : 'UnknownError';
	if (error instanceof BadRequestError) return { errorReason: 'validation', errorName };
	// A publish that a broken tool blocks. The builder must fix the draft, so n8n did not fail.
	if (error instanceof UnprocessableRequestError) return { errorReason: 'validation', errorName };
	if (error instanceof ConflictError) return { errorReason: 'conflict', errorName };
	if (error instanceof NotFoundError) return { errorReason: 'not_found', errorName };
	if (error instanceof ForbiddenError) return { errorReason: 'permission', errorName };
	return { errorReason: 'unexpected', errorName };
}
