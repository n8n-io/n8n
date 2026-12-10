import { OperationalError, type OperationalErrorOptions } from '@n8n/errors';

/**
 * The expression engine did not complete an evaluation. The engine was not
 * available, or it stopped the evaluation at a time or memory limit.
 */
export class ExpressionEngineError extends OperationalError {
	constructor(options?: OperationalErrorOptions);
	constructor(message: string, options?: OperationalErrorOptions);
	constructor(
		messageOrOptions: string | OperationalErrorOptions = {},
		options?: OperationalErrorOptions,
	) {
		if (typeof messageOrOptions === 'string') {
			super(messageOrOptions, options);
		} else {
			super('The expression engine did not complete the evaluation', messageOrOptions);
		}
	}
}
