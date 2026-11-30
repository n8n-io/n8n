import { OperationalError, UserError } from '@n8n/errors';
import { SandboxServiceError, type CodeTaskErrorEvent } from '@n8n/sandbox-client';
import { isRecord } from '@n8n/utils/is-record';

export class CodeSandboxUnavailableError extends OperationalError {
	constructor(cause: SandboxServiceError) {
		super('The code sandbox service is not available', { cause });
	}
}

export class CodeSandboxCrashedError extends OperationalError {
	description =
		'The code sandbox stopped while it ran the code. Run the node again. If the problem continues, process fewer items at a time with a loop node.';

	constructor(reason: string) {
		super(`Node execution failed: ${reason}`);
	}
}

export class CodeSandboxTaskFailedError extends OperationalError {
	constructor(reason: string) {
		super(`The code sandbox could not run the task: ${reason}`);
	}
}

/** Properties that set the identity and the reporting of an error. */
const PROTECTED_PROPERTIES: ReadonlySet<string> = new Set([
	'name',
	'message',
	'level',
	'shouldReport',
	'stack',
] satisfies Array<keyof UserError>);

/** The properties of a user error that an error can carry. */
function withoutProtectedProperties(userError: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(userError).filter(([key]) => !PROTECTED_PROPERTIES.has(key)),
	);
}

/**
 * An error that the user code caused in the code sandbox.
 * It carries the properties of the user error, but not the protected ones.
 * Same behavior as `WrappedExecutionError` of the Code node.
 */
export class CodeSandboxUserError extends UserError {
	constructor(userError: Record<string, unknown>) {
		const message = typeof userError.message === 'string' ? userError.message : 'Unknown error';
		super(message, { cause: userError });
		this.name = 'CodeSandboxUserError';

		Object.assign(this, withoutProtectedProperties(userError));
	}
}

/** The user error of a failed task. The event message replaces a user error that is not an object. */
function userErrorFrom(failure: CodeTaskErrorEvent): Record<string, unknown> {
	return isRecord(failure.userError) ? failure.userError : { message: failure.message };
}

export type CodeSandboxTaskError =
	| CodeSandboxUserError
	| CodeSandboxCrashedError
	| CodeSandboxTaskFailedError;

export function toTaskError(failure: CodeTaskErrorEvent): CodeSandboxTaskError {
	switch (failure.code) {
		case 'user_error':
			return new CodeSandboxUserError(userErrorFrom(failure));
		case 'crashed':
			return new CodeSandboxCrashedError(failure.message);
		default:
			return new CodeSandboxTaskFailedError(failure.message);
	}
}

export function toServiceError(error: unknown, signal?: AbortSignal): unknown {
	const isUnavailable =
		!signal?.aborted &&
		error instanceof SandboxServiceError &&
		(error.status === 0 || error.status === 429 || error.status >= 500);

	return isUnavailable ? new CodeSandboxUnavailableError(error) : error;
}
