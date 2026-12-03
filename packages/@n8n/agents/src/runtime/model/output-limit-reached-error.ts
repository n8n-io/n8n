/**
 * The model reached its output token limit before it returned an answer.
 * `limit` is the limit set on the agent. It is unset when only the provider or
 * the model applied a limit.
 */
export class OutputLimitReachedError extends Error {
	constructor(
		message: string,
		readonly limit?: number,
	) {
		super(message);
		this.name = 'OutputLimitReachedError';
	}
}
