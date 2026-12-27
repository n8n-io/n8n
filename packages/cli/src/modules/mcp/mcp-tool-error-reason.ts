import type { McpServerToolErrorReason, McpServerToolRefusalReason } from '@n8n/api-types';
import { NotFoundError, ForbiddenError, ResponseError, UserError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';
import { NodeError } from 'n8n-workflow';
import { ZodError } from 'zod';

import { FolderNotFoundError } from '@/errors/folder-not-found.error';
import { WorkflowHistoryVersionNotFoundError } from '@/errors/workflow-history-version-not-found.error';

import { McpExecutionTimeoutError, WorkflowAccessError } from './mcp.errors';
import type { WorkflowNotFoundReason } from './mcp.types';

/** Why a tool call failed, in the words that custom MCP servers use. */
export interface ToolErrorReason {
	errorReason: McpServerToolErrorReason;
	refusalReason?: McpServerToolRefusalReason;
}

const ACCESS_REASONS: Record<WorkflowNotFoundReason, ToolErrorReason> = {
	workflow_does_not_exist: { errorReason: 'refused', refusalReason: 'not_found' },
	workflow_archived: { errorReason: 'refused', refusalReason: 'not_found' },
	execution_not_found: { errorReason: 'refused', refusalReason: 'not_found' },
	no_permission: { errorReason: 'refused', refusalReason: 'not_authorized' },
	not_available_in_mcp: { errorReason: 'refused', refusalReason: 'not_callable' },
	workflow_not_active: { errorReason: 'refused', refusalReason: 'not_published' },
	unsupported_trigger: { errorReason: 'refused', refusalReason: 'no_supported_trigger' },
	invalid_pin_data: { errorReason: 'invalid_input' },
	invalid_inputs: { errorReason: 'invalid_input' },
};

const isAccessReason = (reason: unknown): reason is WorkflowNotFoundReason =>
	typeof reason === 'string' && Object.hasOwn(ACCESS_REASONS, reason);

const reasonsOfResults = new WeakMap<object, ToolErrorReason>();

/** Keeps the reason behind an error result, for a tool that has no error to give. */
export function rememberToolErrorReason<T extends object>(result: T, reason: ToolErrorReason): T {
	reasonsOfResults.set(result, reason);
	return result;
}

/**
 * Keeps the reason of the error behind an error result, because the result has only the message.
 * Use it in each `catch` block that returns a result. Without it, a bug in n8n counts as `refused`.
 */
export function rememberToolError<T extends object>(result: T, error: unknown): T {
	return rememberToolErrorReason(result, reasonOfError(error));
}

/** Loading the class would also load the workflow builder package, which the tools load late. */
const isWorkflowCodeError = (error: unknown) =>
	error instanceof Error && error.name === 'WorkflowCodeParseError';

/** An error that no rule knows is `unexpected`: probably a bug in n8n. */
export function reasonOfError(error: unknown): ToolErrorReason {
	if (error instanceof WorkflowAccessError) return ACCESS_REASONS[error.reason];
	if (error instanceof McpExecutionTimeoutError) return { errorReason: 'still_running' };
	if (error instanceof ZodError || isWorkflowCodeError(error)) {
		return { errorReason: 'invalid_input' };
	}
	if (
		error instanceof NotFoundError ||
		error instanceof FolderNotFoundError ||
		error instanceof WorkflowHistoryVersionNotFoundError
	) {
		return { errorReason: 'refused', refusalReason: 'not_found' };
	}
	// A node failed, for example because the external service refused the request.
	if (error instanceof NodeError) return { errorReason: 'run_error' };
	if (error instanceof ForbiddenError) {
		return { errorReason: 'refused', refusalReason: 'not_authorized' };
	}
	if (error instanceof ResponseError && error.httpStatusCode < 500) {
		return { errorReason: 'refused' };
	}
	if (error instanceof UserError) return { errorReason: 'refused' };
	return { errorReason: 'unexpected' };
}

/**
 * The reason behind an error result that a tool returned. `reportedReason` is the `error_reason`
 * that the tool put into its telemetry event. A tool that gives no cause handled the failure
 * itself, so the call is `refused` and not `unexpected`.
 */
export function reasonOfErrorResult(result: object, reportedReason: unknown): ToolErrorReason {
	const remembered = reasonsOfResults.get(result);
	if (remembered) return remembered;
	if (isAccessReason(reportedReason)) return ACCESS_REASONS[reportedReason];

	const output = 'structuredContent' in result ? result.structuredContent : undefined;
	const isFailedRun =
		isRecord(output) && output.status === 'error' && typeof output.executionId === 'string';
	return { errorReason: isFailedRun ? 'run_error' : 'refused' };
}
