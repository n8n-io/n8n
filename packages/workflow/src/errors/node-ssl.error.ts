import { ExecutionBaseError } from './abstract/execution-base.error';

export class NodeSslError extends ExecutionBaseError {
	constructor(cause: Error) {
		// The SSL setup of the user causes this error, so it is a warning and Sentry does not get it.
		super("SSL Issue: consider using the 'Ignore SSL issues' option", { cause, level: 'warning' });
	}
}
