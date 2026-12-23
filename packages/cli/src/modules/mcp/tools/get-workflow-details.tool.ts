import type { User } from '@n8n/db';
import { isRecord } from '@n8n/utils/is-record';
import { isTriggerNodeType, type INode, type INodeTypes } from 'n8n-workflow';
import z from 'zod';

import type { CredentialsService } from '@/credentials/credentials.service';
import type { ProjectService } from '@/services/project.service.ee';
import type { CredentialsFinderService, RoleService, TelemetryProxy } from '@n8n/backend-services';
import type { WorkflowPublicationStatusService } from '@/workflows/publication/workflow-publication-status.service';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { SUPPORTED_MCP_TRIGGERS, USER_CALLED_MCP_TOOL_EVENT } from '../mcp.constants';
import type {
	ToolDefinition,
	WorkflowDetailsResult,
	UserCalledMCPToolEventPayload,
} from '../mcp.types';
import {
	ensureNodeParameters,
	sanitizeNodeCredentials,
	toNodeGroupSummary,
	toTagSummary,
	workflowDetailsOutputSchema,
} from './schemas';
import { trackAndRethrowToolError } from './tool-error.utils';
import { getTriggerDetails, type WebhookEndpoints } from './webhook-utils';
import { getMcpWorkflow, type FoundWorkflow } from './workflow-validation.utils';

const inputSchema = {
	workflowId: z.string().describe('The ID of the workflow to retrieve'),
	detailLevel: z
		.enum(['full', 'structure', 'execution'])
		.prefault('full')
		.describe(
			"Level of detail to return. 'full' (default) includes the complete workflow payload. 'structure' returns the connections, the node groups, and the name and type of each node, without node parameters — prefer it to check the wiring after you create or update a workflow. 'execution' returns only the workflow metadata and trigger information needed to run it — prefer it when the goal is just to execute the workflow via execute_workflow.",
		),
	includePinData: z
		.boolean()
		.prefault(false)
		.describe(
			'Set to true to include the pinned output items of each node. Pinned items can be large, so request them only when you need their content.',
		),
} satisfies z.ZodRawShape;

type WorkflowDetailsLevel = z.infer<typeof inputSchema.detailLevel>;

export type WorkflowDetailsOutputSchema = typeof workflowDetailsOutputSchema;

const SUPPORTED_TRIGGER_TYPES = Object.keys(SUPPORTED_MCP_TRIGGERS);

/**
 * Splits a version's nodes into the triggers MCP can execute directly and the
 * triggers it cannot (e.g. Gmail Trigger). Keeping the unsupported ones lets the
 * notice distinguish a workflow whose triggers MCP can't drive from one with no
 * triggers at all. Disabled nodes are dropped, since they never fire.
 */
const splitTriggers = (candidates: INode[]) => {
	const enabledNodes = candidates.filter((node) => node.disabled !== true);
	return {
		supported: enabledNodes.filter((node) => SUPPORTED_TRIGGER_TYPES.includes(node.type)),
		unsupported: enabledNodes.filter(
			(node) => isTriggerNodeType(node.type) && !SUPPORTED_TRIGGER_TYPES.includes(node.type),
		),
	};
};

/**
 * The published graph, for the full payload only. Null when the workflow has no
 * published version. A bare marker when the published snapshot is the draft:
 * activeVersionId names the published version and any draft change to nodes,
 * connections or node groups regenerates versionId, so equality means the two
 * are byte-identical and repeating the graph would just double the payload.
 */
const toActiveVersionSummary = (workflow: FoundWorkflow) => {
	if (!workflow.activeVersionId || !workflow.activeVersion) return null;
	if (workflow.activeVersionId === workflow.versionId) return { sameAsDraft: true as const };

	const publishedNodes = ensureNodeParameters(workflow.activeVersion.nodes ?? []);
	return {
		sameAsDraft: false as const,
		nodes: publishedNodes.map(sanitizeNodeCredentials),
		connections: workflow.activeVersion.connections ?? {},
		nodeGroups: toNodeGroupSummary(workflow.activeVersion.nodeGroups ?? [], publishedNodes),
	};
};

/**
 * The write paths check only the size of stored pin data, so a workflow saved
 * through the API or an import can hold a value that is not a list of items.
 * Skip such values and items, so that the tool still returns the workflow.
 */
const toReadablePinData = (pinData: unknown) => {
	if (!isRecord(pinData)) return {};
	const readable: Record<string, Array<Record<string, unknown>>> = {};
	for (const [nodeName, items] of Object.entries(pinData)) {
		if (!Array.isArray(items)) continue;
		readable[nodeName] = items.filter(isRecord);
	}
	return readable;
};

const outputSchema = workflowDetailsOutputSchema.shape satisfies z.ZodRawShape;

/**
 * Creates mcp tool definition for retrieving detailed information about a specific workflow, including its trigger details.
 */
export const createWorkflowDetailsTool = (
	user: User,
	baseWebhookUrl: string,
	workflowFinderService: WorkflowFinderService,
	credentialsService: CredentialsService,
	credentialsFinderService: CredentialsFinderService,
	nodeTypes: INodeTypes,
	endpoints: WebhookEndpoints,
	telemetry: TelemetryProxy,
	roleService: RoleService,
	projectService: ProjectService,
	testBaseWebhookUrl: string = baseWebhookUrl,
	publicationStatusService?: WorkflowPublicationStatusService,
): ToolDefinition<typeof inputSchema> => {
	return {
		name: 'get_workflow_details',
		config: {
			description: 'Get detailed information about a specific workflow including trigger details',
			inputSchema,
			outputSchema,
			annotations: {
				title: 'Get Workflow Details',
				readOnlyHint: true, // This tool only reads data
				destructiveHint: false, // No destructive operations
				idempotentHint: true, // Safe to retry multiple times
				openWorldHint: false, // Works with internal n8n data only
			},
		},
		// The SDK parses arguments through the input schema before invoking the
		// handler, so detailLevel arrives with its schema default applied.
		handler: async ({
			workflowId,
			detailLevel,
			includePinData,
		}: {
			workflowId: string;
			detailLevel: WorkflowDetailsLevel;
			includePinData: boolean;
		}) => {
			const parameters = { workflowId, detailLevel, includePinData };
			const telemetryPayload: UserCalledMCPToolEventPayload = {
				user_id: user.id,
				tool_name: 'get_workflow_details',
				parameters,
			};

			try {
				const payload = await getWorkflowDetails(
					user,
					baseWebhookUrl,
					workflowFinderService,
					credentialsService,
					credentialsFinderService,
					nodeTypes,
					endpoints,
					roleService,
					projectService,
					{ workflowId, detailLevel, includePinData },
					testBaseWebhookUrl,
					publicationStatusService,
				);

				// Track successful execution
				telemetryPayload.results = {
					success: true,
					data: {
						workflow_id: workflowId,
						workflow_name: payload.workflow.name,
						trigger_count: payload.workflow.triggerCount,
						node_count: payload.workflow.nodeCount,
					},
				};
				telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);

				return {
					content: [{ type: 'text', text: JSON.stringify(payload) }],
					structuredContent: payload,
				};
			} catch (error) {
				trackAndRethrowToolError(telemetry, telemetryPayload, error);
			}
		},
	};
};

export async function getWorkflowDetails(
	user: User,
	baseWebhookUrl: string,
	workflowFinderService: WorkflowFinderService,
	credentialsService: CredentialsService,
	credentialsFinderService: CredentialsFinderService,
	nodeTypes: INodeTypes,
	endpoints: WebhookEndpoints,
	roleService: RoleService,
	projectService: ProjectService,
	{
		workflowId,
		detailLevel = 'full',
		includePinData = false,
	}: { workflowId: string; detailLevel?: WorkflowDetailsLevel; includePinData?: boolean },
	testBaseWebhookUrl: string = baseWebhookUrl,
	publicationStatusService?: WorkflowPublicationStatusService,
): Promise<WorkflowDetailsResult> {
	const includeGraph = detailLevel === 'full';
	const includeStructure = detailLevel === 'structure';
	// The published version is loaded in both modes: execution mode omits its
	// graph from the payload but still compares its triggers against the draft's
	// to decide whether activeVersionTriggerInfo is needed.
	const workflow = await getMcpWorkflow(
		workflowId,
		user,
		['workflow:read'],
		workflowFinderService,
		{
			includeActiveVersion: true,
			includeTags: true,
			includeParentFolder: true,
			publishHistory: 'none',
		},
	);

	// Compute user scopes for this workflow
	const projectRelations = await projectService.getProjectRelationsForUser(user);
	const workflowWithScopes = roleService.addScopes(workflow, user, projectRelations);
	const scopes = workflowWithScopes.scopes ?? [];
	const canExecute = scopes.includes('workflow:execute');

	const nodes = ensureNodeParameters(workflow.nodes ?? []);

	const noticeFor = async ({ supported, unsupported }: ReturnType<typeof splitTriggers>) =>
		await getTriggerDetails(
			user,
			supported,
			unsupported,
			baseWebhookUrl,
			credentialsService,
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflow.id,
			testBaseWebhookUrl,
		);

	const draftTriggers = splitTriggers(nodes);
	const triggerNotice = await noticeFor(draftTriggers);

	// execute_workflow runs the published version in production mode, so when its
	// triggers diverge from the draft's (edited but not republished), surface the
	// published trigger info alongside the draft's. Publishing points
	// activeVersionId at the version being published, so the relation below is
	// that same version.
	//
	// Two guards keep this off the common path: an unedited draft cannot diverge,
	// and a node-level comparison skips the second lookup when the triggers are
	// untouched. Only a genuinely different notice is emitted, so changes that do
	// not affect trigger info (e.g. node position) stay silent.
	const hasDivergedPublishedVersion =
		workflow.activeVersionId !== null && workflow.activeVersionId !== workflow.versionId;
	const publishedNodes = hasDivergedPublishedVersion ? workflow.activeVersion?.nodes : undefined;
	let activeVersionTriggerNotice: string | undefined;
	if (publishedNodes) {
		// Normalized like the draft nodes, so a node differing only by a missing
		// `parameters` key does not read as a trigger divergence.
		const publishedTriggers = splitTriggers(ensureNodeParameters(publishedNodes));
		if (JSON.stringify(publishedTriggers) !== JSON.stringify(draftTriggers)) {
			const publishedNotice = await noticeFor(publishedTriggers);
			if (publishedNotice !== triggerNotice) {
				activeVersionTriggerNotice = publishedNotice;
			}
		}
	}

	const pinData = toReadablePinData(workflow.pinData);
	const pinnedItemCounts = Object.fromEntries(
		Object.entries(pinData).map(([nodeName, items]) => [nodeName, items.length]),
	);
	const hasPinData = Object.keys(pinnedItemCounts).length > 0;

	const publicationStatus = await publicationStatusService?.getLatestStatus(workflowId);
	const sanitizedWorkflow: WorkflowDetailsResult['workflow'] = {
		id: workflow.id,
		name: workflow.name,
		active: publicationStatus
			? publicationStatus.liveVersionId !== null
			: workflow.activeVersionId !== null,
		...(publicationStatus ? { publicationStatus } : {}),
		isArchived: workflow.isArchived,
		versionId: workflow.versionId,
		activeVersionId: workflow.activeVersionId,
		triggerCount: workflow.triggerCount,
		// Reported in both modes so callers (and telemetry) can size the workflow
		// without the trimmed payload having to carry the nodes.
		nodeCount: nodes.length,
		createdAt: workflow.createdAt.toISOString(),
		updatedAt: workflow.updatedAt.toISOString(),
		settings: workflow.settings ?? null,
		tags: toTagSummary(workflow.tags),
		parentFolderId: workflow.parentFolder?.id ?? null,
		description: workflow.description ?? undefined,
		canExecute,
		...(hasPinData ? { pinnedItemCounts } : {}),
		...(hasPinData && includePinData ? { pinData } : {}),
		// The graph fields dominate the response size; skip them when the caller
		// only needs enough to execute the workflow.
		...(includeGraph
			? {
					connections: workflow.connections ?? {},
					nodes: nodes.map(sanitizeNodeCredentials),
					nodeGroups: toNodeGroupSummary(workflow.nodeGroups ?? [], nodes),
					activeVersion: toActiveVersionSummary(workflow),
					meta: workflow.meta ?? null,
				}
			: {}),
		...(includeStructure
			? {
					connections: workflow.connections ?? {},
					nodes: nodes.map(({ name, type, disabled }) => ({
						name,
						type,
						...(disabled ? { disabled } : {}),
					})),
					nodeGroups: toNodeGroupSummary(workflow.nodeGroups ?? [], nodes),
				}
			: {}),
	};

	return {
		workflow: sanitizedWorkflow,
		triggerInfo: triggerNotice,
		activeVersionTriggerInfo: activeVersionTriggerNotice,
	};
}
