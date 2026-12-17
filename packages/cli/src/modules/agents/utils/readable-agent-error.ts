import { PromptCacheParamsError } from '@n8n/agents';

/** Find an ai-sdk `responseBody` on the error or its `cause` chain (the API error can arrive wrapped). */
function readResponseBody(error: unknown): string | undefined {
	if (typeof error !== 'object' || error === null) return undefined;
	if ('responseBody' in error && typeof error.responseBody === 'string') return error.responseBody;
	if ('cause' in error && error.cause !== error) return readResponseBody(error.cause);
	return undefined;
}

/**
 * The message for the user that an agent run error carries, when it has one: the
 * guidance of a prompt caching error, or the message in an ai-sdk error's JSON
 * `responseBody`, such as the gateway's "switch to your own credential". The bare
 * status text ("Bad Request") says nothing the user can act on.
 *
 * The chat stream and the saved run both use it, so the chat shows the same text
 * while the run streams and after it reloads.
 */
export function readableAgentErrorMessage(error: unknown): string | undefined {
	// Its provider body sits on `cause`. Show the readable message instead.
	if (error instanceof PromptCacheParamsError) return error.message;
	const body = readResponseBody(error);
	if (!body) return undefined;
	try {
		const parsed = JSON.parse(body) as { message?: string; error?: { message?: string } };
		return parsed?.error?.message ?? parsed?.message ?? undefined;
	} catch {
		return undefined;
	}
}
