import { TOOL_CATALOG_CALL_TOOL_NAME, unwrapToolCatalogCall } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

/**
 * Unwraps a `call_tool` tool catalog call into the target tool name and input.
 * Non-catalog calls are returned unchanged (including non-object inputs).
 */
export function unwrapToolCall(
	toolName: string,
	input: unknown,
): { toolName: string; input: unknown } {
	if (toolName !== TOOL_CATALOG_CALL_TOOL_NAME || !isRecord(input)) {
		return { toolName, input };
	}
	const unwrapped = unwrapToolCatalogCall(toolName, input);
	if (unwrapped.toolName === toolName) return { toolName, input };
	return { toolName: unwrapped.toolName, input: unwrapped.args };
}
