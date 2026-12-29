import type { TelemetryProxy } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { ExecutionStatusList, WorkflowExecuteModeList, type ExecutionStatus } from 'n8n-workflow';
import z from 'zod';

import { parseExecutionCursor } from '@/executions/execution-cursor';
import type { ExecutionListService } from '@/executions/execution-list.service';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { rememberToolError } from '../mcp-tool-error-reason';
import { USER_CALLED_MCP_TOOL_EVENT } from '../mcp.constants';
import { WorkflowAccessError } from '../mcp.errors';
import type { ToolDefinition, UserCalledMCPToolEventPayload } from '../mcp.types';
import { createLimitSchema, isoDateTimeSchema } from './schemas';
import { getMcpWorkflow } from './workflow-validation.utils';

/**
 * One search of engine v2 executions returns at most 100, and it refuses a larger
 * limit. The executions list of the editor has the same limit.
 */
const MAX_RESULTS = 100;

const inputSchema = {
	workflowId: z.string().optional().describe('Filter executions by workflow ID'),
	status: z
		.array(z.enum(ExecutionStatusList))
		.optional()
		.describe('Filter by execution status(es)'),
	startedAfter: isoDateTimeSchema({ offset: true })
		.optional()
		.describe('ISO 8601 timestamp — only return executions that started after this time'),
	startedBefore: isoDateTimeSchema({ offset: true })
		.optional()
		.describe('ISO 8601 timestamp — only return executions that started before this time'),
	limit: createLimitSchema(MAX_RESULTS),
	cursor: z
		.string()
		.optional()
		.describe(
			'Cursor for pagination — pass the `nextCursor` from the previous page. Treat it as opaque',
		),
} satisfies z.ZodRawShape;

const outputSchema = {
	data: z
		.array(
			z.object({
				id: z.string().describe('The unique identifier of the execution'),
				workflowId: z.string().describe('The workflow this execution belongs to'),
				status: z.enum(ExecutionStatusList).describe('The execution status'),
				mode: z.enum(WorkflowExecuteModeList).describe('How the execution was triggered'),
				startedAt: z.string().nullable().describe('ISO timestamp when the execution started'),
				stoppedAt: z.string().nullable().describe('ISO timestamp when the execution stopped'),
				waitTill: z
					.string()
					.nullable()
					.describe('ISO timestamp until when the execution is waiting'),
			}),
		)
		.describe('List of executions matching the query'),
	count: z
		.union([z.literal(-1), z.number().int().min(0)])
		.describe('Total matching executions, or -1 if the count is unavailable'),
	estimated: z.boolean().describe('Whether the count is an estimate (for large datasets)'),
	nextCursor: z
		.string()
		.nullable()
		.describe('Cursor for the next page, or null when there is no next page'),
	error: z.string().optional().describe('Error message if the query failed'),
} satisfies z.ZodRawShape;

export const createSearchExecutionsTool = (
	user: User,
	executionListService: ExecutionListService,
	workflowFinderService: WorkflowFinderService,
	telemetry: TelemetryProxy,
): ToolDefinition<typeof inputSchema> => ({
	name: 'search_workflow_executions',
	config: {
		description:
			'Search for workflow executions with optional filters. Returns execution metadata including status, timing, and workflow ID.',
		inputSchema,
		outputSchema,
		annotations: {
			title: 'Search Workflow Executions',
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false,
		},
	},
	handler: async ({
		workflowId,
		status,
		startedAfter,
		startedBefore,
		limit = MAX_RESULTS,
		cursor,
	}: {
		workflowId?: string;
		status?: ExecutionStatus[];
		startedAfter?: string;
		startedBefore?: string;
		limit?: number;
		cursor?: string;
	}) => {
		const parameters = { workflowId, status, startedAfter, startedBefore, limit, cursor };
		const telemetryPayload: UserCalledMCPToolEventPayload = {
			user_id: user.id,
			tool_name: 'search_workflow_executions',
			parameters,
		};

		try {
			// Validate workflow access if workflowId is provided
			if (workflowId) {
				await getMcpWorkflow(
					workflowId,
					user,
					['workflow:read', 'execution:read'],
					workflowFinderService,
				);
			}

			const safeLimit = Math.min(Math.max(1, limit), MAX_RESULTS);
			const sharingOptions = await executionListService.buildSharingOptions('execution:read');
			const parsedCursor = parseExecutionCursor(cursor);

			const query = {
				kind: 'range' as const,
				user,
				sharingOptions,
				// The cursor goes to the list service, which bounds each store itself.
				range: { limit: safeLimit },
				...(workflowId ? { workflowId } : {}),
				...(status?.length ? { status } : {}),
				...(startedAfter ? { startedAfter } : {}),
				...(startedBefore ? { startedBefore } : {}),
				isArchived: false,
				workflowBooleanSettings: [{ key: 'availableInMCP', value: true }],
			};

			const { results, count, estimated, nextCursor } =
				await executionListService.findPageWithCount(query, parsedCursor);

			const data = results.map((execution) => ({
				id: execution.id,
				workflowId: execution.workflowId,
				status: execution.status,
				mode: execution.mode,
				startedAt:
					execution.startedAt instanceof Date
						? execution.startedAt.toISOString()
						: (execution.startedAt ?? null),
				stoppedAt:
					execution.stoppedAt instanceof Date
						? execution.stoppedAt.toISOString()
						: (execution.stoppedAt ?? null),
				waitTill:
					execution.waitTill instanceof Date
						? execution.waitTill.toISOString()
						: (execution.waitTill ?? null),
			}));

			const payload = { data, count, estimated, nextCursor };

			telemetryPayload.results = {
				success: true,
				data: { count, estimated },
			};
			telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);

			return {
				structuredContent: payload,
				content: [{ type: 'text', text: JSON.stringify(payload) }],
			};
		} catch (er) {
			const error = er instanceof Error ? er : new Error(String(er));
			const isAccessError = error instanceof WorkflowAccessError;

			telemetryPayload.results = {
				success: false,
				error: error.message,
				error_reason: isAccessError ? error.reason : undefined,
			};
			telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);

			const output = {
				data: [],
				count: 0,
				estimated: false,
				nextCursor: null,
				error: error.message,
			};
			return rememberToolError(
				{
					content: [{ type: 'text', text: JSON.stringify(output) }],
					structuredContent: output,
					isError: true,
				},
				error,
			);
		}
	},
});
