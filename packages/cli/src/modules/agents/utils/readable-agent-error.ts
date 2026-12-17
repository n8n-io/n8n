import { PromptCacheParamsError } from '@n8n/agents';
import { OperationalError } from '@n8n/errors';

/** An n8n wrapper that only repeats its cause's message adds nothing for the user. */
function hasOwnMessage(error: OperationalError): boolean {
	return !(error.cause instanceof Error) || error.message !== error.cause.message;
}

/** The `message` of a JSON provider body, when it is text. */
function readBodyMessage(body: string): string | undefined {
	try {
		const parsed = JSON.parse(body) as { message?: unknown; error?: { message?: unknown } };
		const message = parsed?.error?.message ?? parsed?.message;
		// Some bodies carry a list of validation messages. Only text can be shown and scrubbed.
		return typeof message === 'string' ? message : undefined;
	} catch {
		return undefined;
	}
}

/**
 * The message for the user that an agent run error carries, when it has one: the
 * message in an ai-sdk error's JSON `responseBody`, such as the gateway's "switch to
 * your own credential". The bare status text ("Bad Request") says nothing the user
 * can act on.
 *
 * The API error can arrive wrapped, so the search follows `cause`. It stops at an
 * error that n8n wrote for the user: a prompt caching error, or an `OperationalError`
 * with its own message, such as the workflow run's structured-output guidance. A
 * wrapper that copies its cause's message does not stop it.
 *
 * The chat stream and the saved run both use it, so the chat shows the same text
 * while the run streams and after it reloads.
 */
export function readableAgentErrorMessage(error: unknown): string | undefined {
	const seen = new Set<unknown>();
	let current = error;
	while (typeof current === 'object' && current !== null && !seen.has(current)) {
		seen.add(current);
		if (
			current instanceof PromptCacheParamsError ||
			(current instanceof OperationalError && hasOwnMessage(current))
		) {
			return current.message || undefined;
		}
		if ('responseBody' in current && typeof current.responseBody === 'string') {
			return readBodyMessage(current.responseBody);
		}
		current = 'cause' in current ? current.cause : undefined;
	}
	return undefined;
}
