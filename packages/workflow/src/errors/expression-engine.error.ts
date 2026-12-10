import { OperationalError, type OperationalErrorOptions } from '@n8n/errors';

export type ExpressionEngineErrorReason = 'not_started' | 'evaluation_failed';

export interface ExpressionEngineErrorOptions extends OperationalErrorOptions {
	reason?: ExpressionEngineErrorReason;
}

/**
 * The expression engine did not complete an evaluation. The engine was not
 * available, or it stopped the evaluation at a time or memory limit.
 */
export class ExpressionEngineError extends OperationalError {
	readonly reason: ExpressionEngineErrorReason;

	constructor(options?: ExpressionEngineErrorOptions);
	constructor(message: string, options?: ExpressionEngineErrorOptions);
	constructor(
		messageOrOptions: string | ExpressionEngineErrorOptions = {},
		options?: ExpressionEngineErrorOptions,
	) {
		if (typeof messageOrOptions === 'string') {
			super(messageOrOptions, options);
			this.reason = options?.reason ?? 'evaluation_failed';
		} else {
			super('The expression engine did not complete the evaluation', messageOrOptions);
			this.reason = messageOrOptions.reason ?? 'evaluation_failed';
		}
	}
}
