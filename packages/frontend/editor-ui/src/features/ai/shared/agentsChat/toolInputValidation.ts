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

function isOpen(message: ChatMessage): boolean {
	return (
		message.status === CHAT_MESSAGE_STATUS.STREAMING ||
		message.status === CHAT_MESSAGE_STATUS.AWAITING_USER ||
		(message.toolCalls ?? []).some((call) => call.state === TOOL_CALL_STATE.SUSPENDED)
	);
}

/**
 * Settles the calls whose input failed the tool schema. This is a display
 * hint: a call is a quiet failed attempt when a later call to the same tool
 * succeeded, or while the last turn is still open (it streams or waits for the
 * user). Otherwise it is an error, so that a broken tool schema stays visible.
 *
 * The rule reads only the calls in the transcript. It does not group them by
 * execution, because steering and a resume after an approval split one run
 * into several executions and messages. Call it after the open cards were
 * corrected against the backend, and after the state of a stream changed.
 */
export function settleRejectedToolInputs(chat: readonly ChatMessage[]): void {
	const calls = chat.flatMap((message) => message.toolCalls ?? []);
	// A message that continues the run (steering, cancelled approval) does not start a new turn.
	const lastUser = chat.findLastIndex(
		(message) => message.role === 'user' && !message.continuesRun,
	);
	const lastTurn = chat.slice(lastUser + 1);
	const lastTurnCalls = new Set(lastTurn.flatMap((message) => message.toolCalls ?? []));
	const lastTurnOpen = lastTurn.some(isOpen);
	calls.forEach((call, index) => {
		if (!call.inputRejected) return;
		const retried = calls
			.slice(index + 1)
			.some(
				(later) =>
					later.tool === call.tool && later.state === TOOL_CALL_STATE.DONE && !later.inputRejected,
			);
		const goesOn = lastTurnOpen && lastTurnCalls.has(call);
		call.state = retried || goesOn ? TOOL_CALL_STATE.DONE : TOOL_CALL_STATE.ERROR;
	});
}
