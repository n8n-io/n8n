import { OperationalError } from '@n8n/errors';

/**
 * The turn stopped because its process shut down or lost the database. Its
 * row is already marked interrupted. Chat replies use neutral text for it.
 */
export class AgentExecutionInterruptedError extends OperationalError {}

/** What a chat user sees when their turn was interrupted. */
export const INTERRUPTED_REPLY_TEXT =
	'⚠️ Your request stopped before the agent could reply. Please send it again.';

/** The stop can arrive wrapped by the agent runtime, so follow the causes. */
export function isAgentExecutionInterrupted(error: unknown): boolean {
	for (let current = error, depth = 0; current && depth < 5; depth++) {
		if (current instanceof AgentExecutionInterruptedError) return true;
		current = current instanceof Error ? current.cause : undefined;
	}
	return false;
}
