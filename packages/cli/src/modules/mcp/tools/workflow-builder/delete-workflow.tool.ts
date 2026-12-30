import type { TelemetryProxy } from '@n8n/backend-services';
import type { OperationContext, User } from '@n8n/db';
import { UserError } from '@n8n/errors';
import z from 'zod';

import type { CollaborationService } from '@/collaboration/collaboration.service';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import type { WorkflowService } from '@/workflows/workflow.service';

import { rememberToolError } from '../../mcp-tool-error-reason';
import { MCP_ARCHIVE_WORKFLOW_TOOL } from './constants';
import { USER_CALLED_MCP_TOOL_EVENT } from '../../mcp.constants';
import type { ToolDefinition, UserCalledMCPToolEventPayload } from '../../mcp.types';
import { getMcpWorkflow } from '../workflow-validation.utils';

const inputSchema = {
	workflowId: z.string().describe('The ID of the workflow to archive'),
} satisfies z.ZodRawShape;

const outputSchema = {
	archived: z.boolean().describe('Whether the workflow was archived'),
	workflowId: z.string().describe('The ID of the archived workflow'),
	name: z.string().describe('The name of the archived workflow'),
} satisfies z.ZodRawShape;

/**
 * MCP tool that archives a workflow in n8n by ID.
 */
export const createArchiveWorkflowTool = (
	user: User,
	workflowFinderService: WorkflowFinderService,
	workflowService: WorkflowService,
	telemetry: TelemetryProxy,
	collaborationService: CollaborationService,
	ctx: OperationContext = {},
): ToolDefinition<typeof inputSchema> => ({
	name: MCP_ARCHIVE_WORKFLOW_TOOL.toolName,
	config: {
		description: 'Archive a workflow in n8n by its ID.',
		inputSchema,
		outputSchema,
		annotations: {
			title: MCP_ARCHIVE_WORKFLOW_TOOL.displayTitle,
			readOnlyHint: false,
			destructiveHint: true,
			idempotentHint: true,
			openWorldHint: false,
		},
	},
	handler: async ({ workflowId }: { workflowId: string }) => {
		const telemetryPayload: UserCalledMCPToolEventPayload = {
			user_id: user.id,
			tool_name: MCP_ARCHIVE_WORKFLOW_TOOL.toolName,
			parameters: { workflowId },
		};

		try {
			await getMcpWorkflow(workflowId, user, ['workflow:delete'], workflowFinderService);

			await collaborationService.ensureWorkflowEditable(workflowId);

			const workflow = await workflowService.archive(user, workflowId, { skipArchived: true }, ctx);

			if (!workflow) {
				throw new UserError("Workflow not found or you don't have permission to archive it.");
			}

			void collaborationService.broadcastWorkflowUpdate(workflowId, user.id).catch(() => {});

			telemetryPayload.results = {
				success: true,
				data: { workflowId },
			};
			telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);

			const output = {
				archived: true,
				workflowId,
				name: workflow.name,
			};

			return {
				content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
				structuredContent: output,
			};
		} catch (error) {
			const errorMessage = error instanceof Error ? error.message : String(error);

			telemetryPayload.results = {
				success: false,
				error: errorMessage,
			};
			telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);

			// Text only: the output schema has no error shape, and clients check structuredContent on errors too.
			return rememberToolError(
				{
					content: [{ type: 'text', text: errorMessage }],
					isError: true,
				},
				error,
			);
		}
	},
});
