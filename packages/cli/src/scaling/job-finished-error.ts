import { jsonSizeExceeds } from '@n8n/utils/json/json-size-exceeds';
import type { ExecutionError, INode } from 'n8n-workflow';

/** Largest error, as JSON, that a `job-finished` message carries unchanged. */
export const JOB_FINISHED_ERROR_MAX_BYTES = 64 * 1024;

/**
 * Length limits for the strings of a summary. JSON escapes a character to at
 * most 6 bytes, so the summary stays below `JOB_FINISHED_ERROR_MAX_BYTES`.
 */
const MAX_TEXT_LENGTH = 2000;
const MAX_STACK_LENGTH = 4000;
const MAX_LABEL_LENGTH = 200;

const cut = (value: unknown, maxLength: number) =>
	typeof value === 'string' ? value.slice(0, maxLength) : undefined;

/** The identity of the node, without its parameters. */
function summarizeNode(node: INode): INode {
	return {
		id: cut(node.id, MAX_LABEL_LENGTH) ?? '',
		name: cut(node.name, MAX_LABEL_LENGTH) ?? '',
		type: cut(node.type, MAX_LABEL_LENGTH) ?? '',
		typeVersion: node.typeVersion,
		position: [0, 0],
		parameters: {},
	};
}

/**
 * Get the error to send in a `job-finished` message.
 *
 * Bull sends the message to Redis two times in one command, and Redis then
 * queues one copy for each process that listens for job progress. An error can
 * be very large, for example when a node keeps the failed request in it. A
 * large error is replaced with a summary. The process that waits for the job
 * reads only the summary fields, and it reads the saved execution when it
 * needs more. The saved execution keeps the full error.
 *
 * @returns `error` itself when it fits, else a new object. `error` is not changed.
 */
export function toJobFinishedError(error: ExecutionError | undefined): ExecutionError | undefined {
	if (error === undefined || !jsonSizeExceeds(error, JOB_FINISHED_ERROR_MAX_BYTES)) return error;

	const summary = {
		name: cut(error.name, MAX_LABEL_LENGTH),
		message: cut(error.message, MAX_TEXT_LENGTH) ?? '',
		description: cut(error.description, MAX_TEXT_LENGTH),
		stack: cut(error.stack, MAX_STACK_LENGTH),
		timestamp: error.timestamp,
		...('httpCode' in error && { httpCode: cut(error.httpCode, MAX_LABEL_LENGTH) }),
		...('node' in error && error.node && { node: summarizeNode(error.node) }),
	};

	// An error in run data is a plain copy of the error fields, not a class instance
	return summary as ExecutionError;
}
