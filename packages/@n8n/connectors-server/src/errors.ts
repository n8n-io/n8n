/** An error with an HTTP status. Its message is safe to show to the caller. */
export class HttpError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

export const badRequest = (message: string) => new HttpError(400, message);
export const unauthorized = (message = 'Sign in to continue') => new HttpError(401, message);
export const forbidden = (message = 'You do not have permission to do this') =>
	new HttpError(403, message);
export const notFound = (what: string) => new HttpError(404, `${what} not found`);

/** An error from a tool call. Its message is written for the LLM that called the tool. */
export class ToolError extends Error {}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
