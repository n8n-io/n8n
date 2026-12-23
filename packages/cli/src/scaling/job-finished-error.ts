import { truncate } from '@n8n/utils/string/truncate';
import type { ExecutionError } from 'n8n-workflow';

import type { JobFinishedError } from './scaling.types';

const MAX_TEXT_LENGTH = 10_000;

const limitText = (value: unknown) =>
	typeof value === 'string' || typeof value === 'number'
		? truncate(String(value), MAX_TEXT_LENGTH)
		: undefined;

/** Keeps large error data, e.g. a request body, out of Redis. */
export function toJobFinishedError(error: ExecutionError): JobFinishedError {
	const node = 'node' in error ? error.node : undefined;

	return {
		name: limitText(error.name),
		message: limitText(error.message) ?? '',
		stack: limitText(error.stack),
		httpCode: 'httpCode' in error ? limitText(error.httpCode) : undefined,
		node: node && { name: node.name, type: node.type },
	};
}
