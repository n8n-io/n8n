import {
	type WorkflowPublicationDetails,
	WorkflowPublicationDetailsSchema,
	type WorkflowPublishBlockedDetails,
	type WorkflowPublishBlockedReason,
	workflowPublishBlockedDetailsShape,
	workflowVersionDescriptionSchema,
	workflowVersionNameSchema,
} from '@n8n/api-types';
import type { TelemetryProxy } from '@n8n/backend-services';
import type { OperationContext, User } from '@n8n/db';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { jsonStringify } from 'n8n-workflow';
import z from 'zod';

import type { CollaborationService } from '@/collaboration/collaboration.service';
import { WorkflowPublishBlockedError } from '@/errors/response-errors/workflow-publish-blocked.error';
import type { WorkflowPublicationStatusService } from '@/workflows/publication/workflow-publication-status.service';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import type { WorkflowService } from '@/workflows/workflow.service';

import { rememberToolError } from '../mcp-tool-error-reason';
import { USER_CALLED_MCP_TOOL_EVENT } from '../mcp.constants';
import { WorkflowAccessError } from '../mcp.errors';
import type {
	ToolDefinition,
	UserCalledMCPToolEventPayload,
	WorkflowNotFoundReason,
} from '../mcp.types';
import { getMcpWorkflow } from './workflow-validation.utils';

const inputSchema = z.object({
	workflowId: z.string().describe('The ID of the workflow to publish'),
	versionId: z
		.string()
		.optional()
		.describe(
			'Optional version ID to publish. If not provided, publishes the current draft version.',
		),
	name: workflowVersionNameSchema.describe(
		'Optional name for the published version. Workflow history shows this name. Use a short label that identifies the version, for example "Add Slack notification". If the version already has a name, this value replaces it.',
	),
	description: workflowVersionDescriptionSchema.describe(
		'Optional description for the published version. Workflow history shows this description. Summarize what changed in this version and why. If the version already has a description, this value replaces it.',
	),
});

type PublishWorkflowOutput = {
	success: boolean;
	workflowId: string;
	activeVersionId: string | null;
	publicationStatus?: WorkflowPublicationDetails;
	error?: string;
} & Partial<WorkflowPublishBlockedDetails>;

const outputSchema = {
	success: z.boolean(),
	workflowId: z.string(),
	activeVersionId: z.string().nullable(),
	publicationStatus: WorkflowPublicationDetailsSchema.optional(),
	error: z.string().optional(),
	reason: workflowPublishBlockedDetailsShape.reason.optional(),
	workflowReviewRequestId: workflowPublishBlockedDetailsShape.workflowReviewRequestId.optional(),
	versionId: workflowPublishBlockedDetailsShape.versionId.optional(),
} satisfies z.ZodRawShape;

/** Only these two failures carry a machine-readable reason; anything else reports just its message. */
const extractErrorReason = (
	error: Error,
): WorkflowPublishBlockedReason | WorkflowNotFoundReason | undefined => {
	if (error instanceof WorkflowPublishBlockedError) return error.details.reason;
	if (error instanceof WorkflowAccessError) return error.reason;
	return undefined;
};

export const createPublishWorkflowTool = (
	user: User,
	workflowFinderService: WorkflowFinderService,
	workflowService: WorkflowService,
	telemetry: TelemetryProxy,
	collaborationService: CollaborationService,
	publicationStatusService?: WorkflowPublicationStatusService,
	ctx: OperationContext = {},
): ToolDefinition<typeof inputSchema.shape> => ({
	name: 'publish_workflow',
	config: {
		description:
			'Publish (activate) a workflow to make it available for production execution. This creates an active version from the current draft. If publicationStatus.status is in_progress, poll get_workflow_details and check workflow.publicationStatus before reporting that the workflow is live. If the result has reason review_required, review_pending or changes_requested, do not retry. Ask the user to submit the workflow for review in the n8n editor, or to wait until the open review closes.',
		inputSchema: inputSchema.shape,
		outputSchema,
		annotations: {
			title: 'Publish Workflow',
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: true,
		},
	},
	handler: async ({ workflowId, versionId, name, description }: z.infer<typeof inputSchema>) => {
		const telemetryPayload: UserCalledMCPToolEventPayload = {
			user_id: user.id,
			tool_name: 'publish_workflow',
			parameters: { workflowId, versionId },
		};

		try {
			const workflow = await getMcpWorkflow(
				workflowId,
				user,
				['workflow:publish'],
				workflowFinderService,
			);
			const requestedVersionId = versionId ?? workflow.versionId;

			await collaborationService.ensureWorkflowEditable(workflowId);

			const activatedWorkflow = await workflowService.activateWorkflow(
				user,
				workflowId,
				{
					versionId: requestedVersionId,
					name,
					description,
					source: 'n8n-mcp',
					publishHistory: 'none',
				},
				ctx,
			);

			void collaborationService.broadcastWorkflowUpdate(workflowId, user.id).catch(() => {});

			const publicationStatus = await publicationStatusService?.waitForPublication(
				workflowId,
				requestedVersionId,
			);
			const replaced =
				publicationStatus !== undefined &&
				(publicationStatus.versionId !== requestedVersionId ||
					publicationStatus.status === 'not_published');
			const publicationError = replaced
				? 'Another publication replaced this request. Check the current workflow publication status.'
				: publicationStatus?.errorMessage;
			const output: PublishWorkflowOutput = {
				success:
					publicationStatus === undefined ||
					(!replaced &&
						publicationStatus.status === 'published' &&
						publicationStatus.liveVersionId === requestedVersionId),
				workflowId: activatedWorkflow.id,
				activeVersionId: activatedWorkflow.activeVersionId,
				...(publicationStatus ? { publicationStatus } : {}),
				...(publicationError ? { error: publicationError } : {}),
			};

			telemetryPayload.results = {
				success: output.success,
				data: {
					workflow_id: workflowId,
					active_version_id: output.activeVersionId,
				},
				...(output.error ? { error: output.error } : {}),
			};
			telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);

			return {
				content: [{ type: 'text', text: jsonStringify(output) }],
				structuredContent: output,
			};
		} catch (er) {
			const error = ensureError(er);
			const publishBlockedDetails =
				error instanceof WorkflowPublishBlockedError ? error.details : undefined;

			const output: PublishWorkflowOutput = {
				success: false,
				workflowId,
				activeVersionId: null,
				error: error.message,
				...publishBlockedDetails,
			};

			telemetryPayload.results = {
				success: false,
				error: error.message,
				error_reason: extractErrorReason(error),
			};
			telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);

			return rememberToolError(
				{
					content: [{ type: 'text', text: jsonStringify(output) }],
					structuredContent: output,
				},
				error,
			);
		}
	},
});
