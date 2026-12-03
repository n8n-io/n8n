import { sanitizeErrorDetail } from './sanitize-error-detail';

const MAX_MESSAGE_LENGTH = 1000;
const MAX_STACK_LENGTH = 8000;
const MAX_CAUSE_DEPTH = 5;

function causeToText(cause: unknown): string {
	if (typeof cause === 'string') return cause;
	if (typeof cause === 'number' || typeof cause === 'boolean' || typeof cause === 'bigint') {
		return cause.toString();
	}
	if (typeof cause !== 'object' || cause === null) return typeof cause;

	try {
		// `JSON.stringify` returns undefined when `toJSON()` does.
		return JSON.stringify(cause) ?? 'object';
	} catch {
		// Cyclic or BigInt values cannot be serialized, so keep only the type.
		return 'object';
	}
}

function scrub(error: Error, depth: number): Error {
	const copy = new Error(sanitizeErrorDetail(error.message, MAX_MESSAGE_LENGTH));
	copy.name = sanitizeErrorDetail(error.name, MAX_MESSAGE_LENGTH);
	copy.stack = error.stack ? sanitizeErrorDetail(error.stack, MAX_STACK_LENGTH) : undefined;

	const { cause } = error;
	if (cause !== undefined && depth < MAX_CAUSE_DEPTH) {
		copy.cause =
			cause instanceof Error
				? scrub(cause, depth + 1)
				: sanitizeErrorDetail(causeToText(cause), MAX_MESSAGE_LENGTH);
	}

	return copy;
}

/**
 * Copies an error and scrubs secrets from its message, stack and cause chain.
 * The copy is a plain `Error`. It keeps the name, message, stack and causes.
 * It drops all other properties, such as `extra`, `tags` and response data,
 * because they can hold secrets in any shape.
 */
export function scrubErrorCopy(error: Error): Error {
	return scrub(error, 0);
}
