import { UserError } from '@n8n/errors';

/**
 * Thrown when execution admission or `workflow.preExecute` refuses the run.
 * The original error is kept as `cause` so HTTP and parent-workflow callers still see it.
 */
export class PreExecuteBlockedError extends UserError {
	override readonly cause: Error;

	constructor(cause: Error) {
		super(cause.message, { cause });
		this.cause = cause;
	}

	static unwrap(error: unknown): unknown {
		return error instanceof PreExecuteBlockedError ? error.cause : error;
	}
}
