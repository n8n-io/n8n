import { OperationalError, type OperationalErrorOptions } from '@n8n/errors';

/**
 * The expression engine did not complete an evaluation. The engine was not
 * available, or it stopped the evaluation at a time or memory limit.
 */
export class ExpressionEngineError extends OperationalError {
	constructor(options: OperationalErrorOptions = {}) {
		super('The expression engine did not complete the evaluation', options);
	}
}
