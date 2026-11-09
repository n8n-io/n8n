import { isRecord } from '@n8n/utils/is-record';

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
