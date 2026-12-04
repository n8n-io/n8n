import { isRecord } from '@n8n/utils/is-record';

import { CHAT_MESSAGE_STATUS, TOOL_CALL_STATE } from './constants';
import type { ChatMessage } from './types';

// The agent runtime and the AI SDK both start a schema rejection with this text.
const INVALID_TOOL_INPUT_ERROR =
	/^(?:Error: )?(?:AI_InvalidToolInputError: )?Invalid input for tool (\S+):/;

/**
 * Whether a tool error says that the call input did not match the tool schema.
 * The model gets this error as a tool result and can correct the call, so the
 * chat shows the call as a failed attempt and not as a tool failure.
 */
export function isToolInputValidationError(toolName: string, output: unknown): boolean {
	if (isRecord(output)) {
		// The stream can send the AI SDK error object before its message text.
		if (output.name === 'AI_InvalidToolInputError') return output.toolName === toolName;
		return isToolInputValidationError(toolName, output.error);
	}
	return typeof output === 'string' && INVALID_TOOL_INPUT_ERROR.exec(output)?.[1] === toolName;
}

/**
 * Settles the calls of one turn whose input failed the tool schema. Such a
 * call stays a quiet failed attempt when a later call to the same tool in the
 * turn succeeded, or while the turn still runs. When the turn ends without a
 * successful retry, the call is an error, so that a broken tool schema stays
 * visible to the user. A run that waits for the user, for example for an
 * approval, has not ended: the model has not had its chance to retry yet.
 */
export function settleRejectedToolInputs(
	turnMessages: Iterable<ChatMessage>,
	turnEnded: boolean,
): void {
	const messages = [...turnMessages];
	const calls = messages.flatMap((message) => message.toolCalls ?? []);
	const waiting =
		messages.some((message) => message.status === CHAT_MESSAGE_STATUS.AWAITING_USER) ||
		calls.some((call) => call.state === TOOL_CALL_STATE.SUSPENDED);
	turnEnded = turnEnded && !waiting;
	calls.forEach((call, index) => {
		if (!call.inputRejected) return;
		const retried = calls
			.slice(index + 1)
			.some(
				(later) =>
					later.tool === call.tool && later.state === TOOL_CALL_STATE.DONE && !later.inputRejected,
			);
		call.state = retried || !turnEnded ? TOOL_CALL_STATE.DONE : TOOL_CALL_STATE.ERROR;
	});
}
