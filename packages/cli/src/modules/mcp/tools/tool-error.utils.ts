import type { TelemetryProxy } from '@n8n/backend-services';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';

import { USER_CALLED_MCP_TOOL_EVENT } from '../mcp.constants';
import { rememberToolError } from '../mcp-tool-error-reason';
import type { UserCalledMCPToolEventPayload } from '../mcp.types';

/**
 * Tracks a failed tool call and returns its error result.
 *
 * Clients built on the MCP TypeScript SDK validate `structuredContent` against the
 * tool's output schema also when `isError` is set. So pass `formatOutput` only when
 * its shape conforms to that schema. Without it, the result carries the plain error
 * message as text only. The `mcp-tool-called` audit event then reads that text as
 * the error message.
 */
export function trackAndReturnToolError(
	telemetry: TelemetryProxy,
	telemetryPayload: UserCalledMCPToolEventPayload,
	error: unknown,
	formatOutput?: (message: string) => Record<string, unknown>,
) {
	const errorMessage = getErrorMessage(error);
	telemetryPayload.results = { success: false, error: errorMessage };
	telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);

	const result = errorResult(errorMessage, formatOutput?.(errorMessage));
	return rememberToolError(result, error);
}

function errorResult(errorMessage: string, output?: Record<string, unknown>) {
	if (!output) {
		return { content: [{ type: 'text' as const, text: errorMessage }], isError: true };
	}
	return {
		content: [{ type: 'text' as const, text: JSON.stringify(output) }],
		structuredContent: output,
		isError: true,
	};
}

export function trackAndRethrowToolError(
	telemetry: TelemetryProxy,
	telemetryPayload: UserCalledMCPToolEventPayload,
	error: unknown,
): never {
	telemetryPayload.results = {
		success: false,
		error: getErrorMessage(error),
	};
	telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);
	throw error;
}
