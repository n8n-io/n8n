import {
	AddMcpServerAgentToolDto,
	AddMcpServerNodeToolDto,
	AddMcpServerToolsDto,
	applyMcpServerAppPatch,
	CreateMcpServerDto,
	MCP_SERVER_ACTION_SCOPES,
	MCP_SERVER_TOOL_INPUTS_MAX_COUNT,
	mcpServerAppForReading,
	mcpServerAppPatchSchema,
	mcpServerAppSummary,
	mcpServerDescriptionSchema,
	mcpServerNameSchema,
	mcpServerNodeToolSchema,
	mcpServerSlugFromName,
	mcpServerSlugSchema,
	mcpServerToolDescriptionSchema,
	mcpServerToolInputDescriptionSchema,
	mcpServerToolNameSchema,
	n8nIdSchema,
	PublishMcpServerDto,
	UpdateMcpServerDto,
	UpdateMcpServerNodeToolDto,
	UpdateMcpServerToolDto,
	type McpServerListItem,
	type McpServerResponse,
	type McpServerToolDetailResponse,
	type McpServerToolResponse,
} from '@n8n/api-types';
import { ProjectScopeService, TelemetryProxy, UrlService } from '@n8n/backend-services';
import { ProjectRepository, type User } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { ForbiddenError, ResponseError, UserError } from '@n8n/errors';
import type { Scope } from '@n8n/permissions';
import { z } from 'zod';

import {
	MCP_ADD_CUSTOM_MCP_SERVER_AGENT_TOOL_NAME,
	MCP_ADD_CUSTOM_MCP_SERVER_NODE_TOOL_NAME,
	MCP_ADD_CUSTOM_MCP_SERVER_WORKFLOW_TOOLS_TOOL_NAME,
	MCP_CREATE_CUSTOM_MCP_SERVER_TOOL_NAME,
	MCP_DELETE_CUSTOM_MCP_SERVER_TOOL_NAME,
	MCP_GET_CUSTOM_MCP_SERVER_TOOL_NAME,
	MCP_LIST_CUSTOM_MCP_SERVER_TOOL_CANDIDATES_TOOL_NAME,
	MCP_LIST_CUSTOM_MCP_SERVERS_TOOL_NAME,
	MCP_PUBLISH_CUSTOM_MCP_SERVER_TOOL_NAME,
	MCP_REMOVE_CUSTOM_MCP_SERVER_TOOL_NAME,
	MCP_UNPUBLISH_CUSTOM_MCP_SERVER_TOOL_NAME,
	MCP_UPDATE_CUSTOM_MCP_SERVER_TOOL_NAME,
	MCP_UPDATE_CUSTOM_MCP_SERVER_TOOL_ITEM_NAME,
	USER_CALLED_MCP_TOOL_EVENT,
} from '../../mcp.constants';
import type { RegisterToolFn, UserCalledMCPToolEventPayload } from '../../mcp.types';
import { trackAndReturnToolError } from '../tool-error.utils';
import { toolResult } from '../tool-result.utils';

const CANDIDATE_LIMIT_DEFAULT = 50;
const CANDIDATE_LIMIT_MAX = 100;
const DRAFT_NOTE = 'The change goes to the draft. Publish the server to make it live.';

const projectIdField = z
	.string()
	.min(1)
	.optional()
	.describe(
		'Project ID from search_projects or list_custom_mcp_servers. Omit to use your personal project.',
	);

const serverIdField = z
	.guid()
	.describe('Server ID from list_custom_mcp_servers or create_custom_mcp_server');

const toolIdField = z.guid().describe('Tool ID from get_custom_mcp_server');

const listServersInput = {
	projectId: z
		.string()
		.min(1)
		.optional()
		.describe(
			'Optional project ID from search_projects. When omitted, lists servers across every project you can access.',
		),
} satisfies z.ZodRawShape;

const getServerInput = {
	serverId: serverIdField,
	projectId: projectIdField,
	toolId: z
		.guid()
		.optional()
		.describe(
			'Optional tool ID from this server. When set, returns full details for that tool (source name, trigger inputs and settings, output fields, or node configuration).',
		),
	appId: mcpServerAppPatchSchema.shape.id
		.optional()
		.describe(
			'Optional app ID from server.apps. When set, also returns the HTML and samples of that app as app. A placeholder replaces each long base64 run.',
		),
} satisfies z.ZodRawShape;

const createServerInput = {
	name: mcpServerNameSchema.describe('Display name of the custom MCP server'),
	projectId: projectIdField,
	slug: mcpServerSlugSchema
		.optional()
		.describe(
			'Optional URL slug for /mcp-servers/<slug>. Derived from name when omitted. Must be unique on the instance.',
		),
	description: mcpServerDescriptionSchema
		.optional()
		.describe(
			'Optional server description. Connected AI clients receive this text as the MCP server instructions.',
		),
} satisfies z.ZodRawShape;

const updateServerInput = {
	serverId: serverIdField,
	projectId: projectIdField,
	name: mcpServerNameSchema.optional().describe('New display name for the server'),
	app: mcpServerAppPatchSchema
		.optional()
		.describe(
			'Create, change, or remove one draft MCP App. Send only what changes: n8n keeps the other fields and the other apps. To change the HTML, read it with get_custom_mcp_server (appId), then send htmlEdits. In html and htmlEdits, copy each base64 placeholder as it is: n8n puts the data back. ' +
				'First add ordinary server tools. Use tools[].id, not targetId. entryToolIds open this UI for the model and apps; sharedToolIds are visible to both, appOnlyToolIds only to apps. Other tools are model-only. Visibility applies server-wide, not as authorization. ' +
				'Write html as a body fragment with inline styles and scripts only. No network or imports. n8n supplies window.mcpApp. ' +
				'Example: configure a Data Table Get rows node or workflow as list_tasks. Use samples: {"list_tasks":{"data":[{"title":"Plan"}]}}. ' +
				'Send samples with a new app: the preview in n8n shows them and runs no tool. Each value is fictional structuredContent in the real result shape. A sample for each entry tool is required. Add one for each tool the app calls. The user can edit samples, so send only the sample that changes. For a request for other preview data, change only samples. ' +
				'Initial result: <pre id="rows"></pre><script>window.mcpApp.onResult(r => document.querySelector("#rows").textContent = JSON.stringify(r.structuredContent?.data))</script>. ' +
				'On user action, await window.mcpApp.callTool(toolName, args). Both give the full CallToolResult. Check isError. Use toolName for calls and samples. Write the name in the call, so n8n can update it when the tool gets a new name. Save a form from the onclick of a type="button" button: the sandbox blocks onsubmit. ' +
				'For the chat: sendMessage(text), updateContext(text), openLink(url) give true or false; setDisplayMode("fullscreen") gives the mode; await supports("message" | "context" | "links" | "fullscreen") before you show a control. ' +
				'Plain HTML elements follow the client theme. Classes: stack, row, card, badge, muted, primary, danger. Colors: var(--app-text), --app-muted, --app-subtle, --app-border, --app-info. ' +
				'Remote images need imageDomains. Read the fields of a tool with get_custom_mcp_server (toolId). Do not invent fields or filter values.',
		),
	description: mcpServerDescriptionSchema
		.optional()
		.describe('New server description (sent to connected AI clients as MCP instructions)'),
	slug: mcpServerSlugSchema
		.optional()
		.describe(
			'New URL slug for /mcp-servers/<slug>. Set only on request. The Test URL changes now. The production URL changes when you publish.',
		),
	expectedSlug: mcpServerSlugSchema
		.optional()
		.describe('Optional current slug guard when changing slug'),
} satisfies z.ZodRawShape;

const serverTargetInput = {
	serverId: serverIdField,
	projectId: projectIdField,
} satisfies z.ZodRawShape;

const publishServerInput = {
	...serverTargetInput,
	draftVersionId: PublishMcpServerDto.schema.shape.draftVersionId.describe(
		'The server.changeset.draftVersionId from get_custom_mcp_server that the user reviewed and approved.',
	),
	versionName: PublishMcpServerDto.schema.shape.versionName.describe('Name for this version'),
	description: PublishMcpServerDto.schema.shape.description.describe(
		'Optional version description',
	),
} satisfies z.ZodRawShape;

const listCandidatesInput = {
	serverId: serverIdField,
	projectId: projectIdField,
	kind: z
		.enum(['workflow', 'agent'])
		.prefault('workflow')
		.describe('Candidate type to list: workflow (default) or agent'),
	query: z
		.string()
		.optional()
		.describe('Filter candidates whose name or description contains this text (case-insensitive)'),
	limit: z
		.number()
		.int()
		.min(1)
		.max(CANDIDATE_LIMIT_MAX)
		.prefault(CANDIDATE_LIMIT_DEFAULT)
		.describe(`Maximum candidates to return (default ${CANDIDATE_LIMIT_DEFAULT})`),
	includeUnusable: z
		.boolean()
		.prefault(false)
		.describe(
			'When true, includes items that cannot be added (or are already added) along with their reason.',
		),
} satisfies z.ZodRawShape;

const addWorkflowToolsInput = {
	serverId: serverIdField,
	projectId: projectIdField,
	workflowIds: z
		.array(n8nIdSchema)
		.min(1)
		.max(100)
		.describe(
			'Workflow IDs in the server project from list_custom_mcp_server_tool_candidates or search_workflows',
		),
	toolName: mcpServerToolNameSchema
		.optional()
		.describe(
			'Optional tool name (lowercase letters, digits, underscores). Only allowed when adding one workflow.',
		),
	description: mcpServerToolDescriptionSchema
		.optional()
		.describe('Optional tool description for AI clients. Only allowed when adding one workflow.'),
	inputDescriptions: z
		.record(z.string(), mcpServerToolInputDescriptionSchema)
		.optional()
		.describe(
			'Optional map of trigger input name to description. Only allowed when adding one workflow.',
		),
	allowDraft: z
		.boolean()
		.prefault(false)
		.describe(
			'Allow an unpublished workflow with a valid trigger for testing. Publish the workflow before the server. Defaults to false.',
		),
} satisfies z.ZodRawShape;

const addAgentToolInput = {
	serverId: serverIdField,
	projectId: projectIdField,
	agentId: n8nIdSchema.describe(
		'Agent ID in the server project from list_custom_mcp_server_tool_candidates (kind="agent") or search_agents',
	),
	toolName: mcpServerToolNameSchema
		.optional()
		.describe('Optional tool name (lowercase letters, digits, underscores)'),
	description: mcpServerToolDescriptionSchema
		.optional()
		.describe('Optional tool description for AI clients'),
	allowDraft: z
		.boolean()
		.prefault(false)
		.describe(
			'Allow an unpublished agent for testing. Publish the agent before the server. Defaults to false.',
		),
} satisfies z.ZodRawShape;

const addNodeToolInput = {
	serverId: serverIdField,
	projectId: projectIdField,
	node: mcpServerNodeToolSchema.describe(
		'Node tool definition: name, nodeType, nodeTypeVersion, nodeParameters, and optional credentials from the server project.',
	),
} satisfies z.ZodRawShape;

// JSON-Schema-safe mirror of mcpServerToolInputSettingsSchema; the handler still parses through
// UpdateMcpServerToolDto to enforce depth, byte size, and finite-JSON rules.
const toolInputSettingSchema = z.union([
	z.object({
		mode: z.literal('ai'),
		description: mcpServerToolInputDescriptionSchema,
		required: z.boolean(),
	}),
	z.object({
		mode: z.literal('fixed'),
		value: z
			.unknown()
			.describe('Fixed JSON value matching the declared trigger input type, or null'),
	}),
]);

const updateToolInput = {
	serverId: serverIdField,
	projectId: projectIdField,
	toolId: toolIdField,
	toolName: mcpServerToolNameSchema
		.optional()
		.describe(
			'New tool name (lowercase letters, digits, underscores). For workflow or agent tools.',
		),
	description: mcpServerToolDescriptionSchema
		.optional()
		.describe('New tool description for AI clients. For workflow or agent tools.'),
	inputs: z
		.record(z.string().min(1).max(256), toolInputSettingSchema)
		.refine((inputs) => Object.keys(inputs).length <= MCP_SERVER_TOOL_INPUTS_MAX_COUNT, {
			message: `Send at most ${MCP_SERVER_TOOL_INPUTS_MAX_COUNT} inputs.`,
		})
		.optional()
		.describe(
			'Trigger input settings keyed by input name (workflow tools only). Use mode="ai" with description and required, or mode="fixed" with value.',
		),
	node: mcpServerNodeToolSchema
		.optional()
		.describe(
			'Replacement node configuration (node tools only). Do not combine with toolName, description, or inputs.',
		),
} satisfies z.ZodRawShape;

const removeToolInput = {
	serverId: serverIdField,
	projectId: projectIdField,
	toolId: toolIdField,
} satisfies z.ZodRawShape;

type ListServersInput = z.infer<z.ZodObject<typeof listServersInput>>;
type GetServerInput = z.infer<z.ZodObject<typeof getServerInput>>;
type CreateServerInput = z.infer<z.ZodObject<typeof createServerInput>>;
type UpdateServerInput = z.infer<z.ZodObject<typeof updateServerInput>>;
type ServerTargetInput = z.infer<z.ZodObject<typeof serverTargetInput>>;
type PublishServerInput = z.infer<z.ZodObject<typeof publishServerInput>>;
type ListCandidatesInput = z.infer<z.ZodObject<typeof listCandidatesInput>>;
type AddWorkflowToolsInput = z.infer<z.ZodObject<typeof addWorkflowToolsInput>>;
type AddAgentToolInput = z.infer<z.ZodObject<typeof addAgentToolInput>>;
type AddNodeToolInput = z.infer<z.ZodObject<typeof addNodeToolInput>>;
type UpdateToolInput = z.infer<z.ZodObject<typeof updateToolInput>>;
type RemoveToolInput = z.infer<z.ZodObject<typeof removeToolInput>>;

function formatTool(tool: McpServerToolResponse) {
	return {
		id: tool.id,
		kind: tool.kind,
		targetId: tool.targetId,
		toolName: tool.toolName,
		description: tool.description,
		position: tool.position,
		brokenReason: tool.brokenReason,
		...(tool.nodeName !== undefined ? { nodeName: tool.nodeName } : {}),
		...(tool.nodeType !== undefined ? { nodeType: tool.nodeType } : {}),
		createdAt: tool.createdAt,
		updatedAt: tool.updatedAt,
	};
}

function formatToolDetail(tool: McpServerToolDetailResponse) {
	return {
		...formatTool(tool),
		sourceName: tool.sourceName,
		inputs: tool.inputs,
		outputs: tool.outputs,
		...(tool.node !== undefined ? { node: tool.node } : {}),
	};
}

/**
 * Registers n8n MCP tools for building and managing custom MCP servers.
 * Every handler enforces the instance feature flag and the same project RBAC scopes as the REST
 * controllers via `MCP_SERVER_ACTION_SCOPES`.
 */
@Service()
export class McpCustomServerToolsService {
	constructor(
		private readonly telemetry: TelemetryProxy,
		private readonly projectScopeService: ProjectScopeService,
		private readonly projectRepository: ProjectRepository,
		private readonly urlService: UrlService,
	) {}

	registerTools(registerTool: RegisterToolFn, user: User): void {
		const actor = { userId: user.id, source: 'mcp' as const };

		registerTool({
			name: MCP_LIST_CUSTOM_MCP_SERVERS_TOOL_NAME,
			config: {
				description:
					'List custom MCP servers you can access, optionally filtered to one project. Returns each server with its publish state, production URL, share URL, editor URL, and tool count.',
				inputSchema: listServersInput,
				annotations: {
					title: 'List Custom MCP Servers',
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: false,
				},
			},
			handler: async (input: ListServersInput) =>
				await this.run(
					user,
					MCP_LIST_CUSTOM_MCP_SERVERS_TOOL_NAME,
					{ projectId: input.projectId },
					async () => {
						const { servers } = await this.loadServices();
						let list: McpServerListItem[];
						if (input.projectId) {
							await this.assertProjectScope(user, input.projectId, MCP_SERVER_ACTION_SCOPES.list);
							list = await servers.list(input.projectId, user);
						} else {
							list = await servers.listForUser(user);
						}
						return {
							ok: true,
							count: list.length,
							servers: list.map((item) => this.formatServerListItem(item)),
						};
					},
				),
		});

		registerTool({
			name: MCP_GET_CUSTOM_MCP_SERVER_TOOL_NAME,
			config: {
				description:
					'Read the draft, all tools, MCP Apps (server.apps, without their HTML and samples; pass appId for those), broken tool reasons, publishState, production URL (serverUrl), Test URL (previewUrl) and pending changes (changeset) of a custom MCP server. Pass toolId to inspect one tool in detail. Before publishing, suggest testing at previewUrl. Sign in as an editor to run workflow and agent drafts. Name the workflows or agents in changeset.blockers that need publication first. Use the n8n UI to revert or view version history.',
				inputSchema: getServerInput,
				annotations: {
					title: 'Get Custom MCP Server',
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: false,
				},
			},
			handler: async (input: GetServerInput) =>
				await this.run(
					user,
					MCP_GET_CUSTOM_MCP_SERVER_TOOL_NAME,
					{ serverId: input.serverId, projectId: input.projectId, hasToolId: !!input.toolId },
					async () => {
						const { servers, tools } = await this.loadServices();
						const projectId = await this.resolveProjectId(
							user,
							input.projectId,
							MCP_SERVER_ACTION_SCOPES.read,
						);
						const details = await servers.getWithChangeset(projectId, input.serverId);
						const apps = details.apps ?? [];
						const server = {
							...this.formatServer(details),
							serverUrl: details.serverUrl,
							previewUrl: details.previewUrl,
							changeset: details.changeset,
							apps: apps.map(mcpServerAppSummary),
						};
						const found = apps.find(({ id }) => id === input.appId);
						if (input.appId && !found) {
							throw new UserError(`The server has no app "${input.appId}".`);
						}
						const app = found ? { app: mcpServerAppForReading(found) } : {};
						if (input.toolId) {
							const tool = await tools.getToolDetail(user, projectId, server.id, input.toolId);
							return { ok: true, server, tool: formatToolDetail(tool), ...app };
						}
						const serverTools = await tools.listTools(projectId, server.id);
						return { ok: true, tools: serverTools.map(formatTool), server, ...app };
					},
				),
		});

		registerTool({
			name: MCP_CREATE_CUSTOM_MCP_SERVER_TOOL_NAME,
			config: {
				description: `Create a custom MCP server in a project. After publication, AI clients can use selected workflows, agents, or nodes of that project at a dedicated MCP URL. Omit projectId for your personal project, or call search_projects first for a team project. ${DRAFT_NOTE}`,
				inputSchema: createServerInput,
				annotations: {
					title: 'Create Custom MCP Server',
					readOnlyHint: false,
					destructiveHint: false,
					idempotentHint: false,
					openWorldHint: false,
				},
			},
			handler: async (input: CreateServerInput) =>
				await this.run(
					user,
					MCP_CREATE_CUSTOM_MCP_SERVER_TOOL_NAME,
					{ projectId: input.projectId, hasSlug: input.slug !== undefined },
					async () => {
						const slug = input.slug ?? mcpServerSlugFromName(input.name);
						if (!slug) {
							throw new UserError(
								'The name has no letters or digits that a URL can use. Pass a slug, for example "sales-tools".',
							);
						}
						const dto = CreateMcpServerDto.parse({
							name: input.name,
							slug,
							description: input.description,
						});
						const { servers } = await this.loadServices();
						const projectId = await this.resolveProjectId(
							user,
							input.projectId,
							MCP_SERVER_ACTION_SCOPES.create,
						);
						const server = await servers.create(projectId, dto, actor);
						return {
							ok: true,
							server: this.formatServer(server),
						};
					},
				),
		});

		registerTool({
			name: MCP_UPDATE_CUSTOM_MCP_SERVER_TOOL_NAME,
			config: {
				description: `Update a custom MCP server name, description, URL slug, or one of its MCP Apps. Show all new tools and visibility changes of an app to the user. Read the draft again to review changeset.appChanges. A slug change affects the Test URL now and the production URL only after publication. ${DRAFT_NOTE}`,
				inputSchema: updateServerInput,
				annotations: {
					title: 'Update Custom MCP Server',
					readOnlyHint: false,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: false,
				},
			},
			handler: async (input: UpdateServerInput) =>
				await this.run(
					user,
					MCP_UPDATE_CUSTOM_MCP_SERVER_TOOL_NAME,
					{
						serverId: input.serverId,
						projectId: input.projectId,
						changesSlug: input.slug !== undefined,
					},
					async () => {
						const { servers } = await this.loadServices();
						const projectId = await this.resolveProjectId(
							user,
							input.projectId,
							MCP_SERVER_ACTION_SCOPES.update,
						);
						// The patch applies to the draft of this moment. The save fails when the draft
						// changes between this read and the save.
						let appChanges = {};
						if (input.app !== undefined) {
							const draft = await servers.get(projectId, input.serverId);
							const patched = applyMcpServerAppPatch(draft.apps ?? [], input.app);
							if ('error' in patched) throw new UserError(patched.error);
							appChanges = { apps: patched.apps, draftVersionId: draft.draftVersionId };
						}
						const dto = UpdateMcpServerDto.parse({
							...(input.name !== undefined ? { name: input.name } : {}),
							...(input.description !== undefined ? { description: input.description } : {}),
							...(input.slug !== undefined ? { slug: input.slug } : {}),
							...(input.expectedSlug !== undefined ? { expectedSlug: input.expectedSlug } : {}),
							...appChanges,
						});
						const server = await servers.update(projectId, input.serverId, dto, actor);
						return {
							ok: true,
							server: this.formatServer(server),
						};
					},
				),
		});

		registerTool({
			name: MCP_PUBLISH_CUSTOM_MCP_SERVER_TOOL_NAME,
			config: {
				description:
					'Publish a custom MCP server draft to production. First call get_custom_mcp_server. Suggest testing at the Test URL (previewUrl): sign in as an editor to run workflow and agent drafts. If blocked, name the workflows or agents in changeset.blockers to publish first or explain why they cannot run. Show the changeset, including appChanges, and every tool with its visibility. Get explicit approval from the user before publishing. If the draft changes, repeat the review and approval.',
				inputSchema: publishServerInput,
				annotations: {
					title: 'Publish Custom MCP Server',
					readOnlyHint: false,
					destructiveHint: false,
					idempotentHint: false,
					openWorldHint: false,
				},
			},
			handler: async (input: PublishServerInput) =>
				await this.run(
					user,
					MCP_PUBLISH_CUSTOM_MCP_SERVER_TOOL_NAME,
					{ serverId: input.serverId, projectId: input.projectId },
					async () => {
						const { serverId, projectId: requestedProjectId, ...version } = input;
						const dto = PublishMcpServerDto.parse(version);
						const { servers } = await this.loadServices();
						const projectId = await this.resolveProjectId(
							user,
							requestedProjectId,
							MCP_SERVER_ACTION_SCOPES.publish,
						);
						const server = await servers.publish(projectId, serverId, dto, actor);
						return { ok: true, server: this.formatServer(server) };
					},
				),
		});

		registerTool({
			name: MCP_UNPUBLISH_CUSTOM_MCP_SERVER_TOOL_NAME,
			config: {
				description:
					'Unpublish a custom MCP server. The production URL immediately returns 404. n8n keeps the draft, connections and blocks. First call get_custom_mcp_server, show the changeset, explain the loss of access and get explicit approval from the user.',
				inputSchema: serverTargetInput,
				annotations: {
					title: 'Unpublish Custom MCP Server',
					readOnlyHint: false,
					destructiveHint: true,
					idempotentHint: false,
					openWorldHint: false,
				},
			},
			handler: async (input: ServerTargetInput) =>
				await this.run(
					user,
					MCP_UNPUBLISH_CUSTOM_MCP_SERVER_TOOL_NAME,
					{ serverId: input.serverId, projectId: input.projectId },
					async () => {
						const { servers } = await this.loadServices();
						const projectId = await this.resolveProjectId(
							user,
							input.projectId,
							MCP_SERVER_ACTION_SCOPES.unpublish,
						);
						const server = await servers.unpublish(projectId, input.serverId, actor);
						return { ok: true, server: this.formatServer(server) };
					},
				),
		});

		registerTool({
			name: MCP_DELETE_CUSTOM_MCP_SERVER_TOOL_NAME,
			config: {
				description:
					'Delete a custom MCP server. Connected AI clients lose access immediately and its URL slug stays permanently reserved. Call only when the user explicitly asks to delete the server.',
				inputSchema: serverTargetInput,
				annotations: {
					title: 'Delete Custom MCP Server',
					readOnlyHint: false,
					destructiveHint: true,
					idempotentHint: false,
					openWorldHint: false,
				},
			},
			handler: async (input: ServerTargetInput) =>
				await this.run(
					user,
					MCP_DELETE_CUSTOM_MCP_SERVER_TOOL_NAME,
					{ serverId: input.serverId, projectId: input.projectId },
					async () => {
						const { servers } = await this.loadServices();
						const projectId = await this.resolveProjectId(
							user,
							input.projectId,
							MCP_SERVER_ACTION_SCOPES.delete,
						);
						await servers.delete(projectId, input.serverId, actor);
						return {
							ok: true,
							deleted: true,
							serverId: input.serverId,
							projectId,
						};
					},
				),
		});

		registerTool({
			name: MCP_LIST_CUSTOM_MCP_SERVER_TOOL_CANDIDATES_TOOL_NAME,
			config: {
				description:
					'List workflows or agents in a custom MCP server project that can be added as tools. Workflows must start with a supported trigger (When Executed by Another Workflow, Webhook, Form Trigger, Chat Trigger, or Schedule Trigger) and allow calls from other workflows. Set includeUnusable=true to see unpublished items and other reasons for exclusion.',
				inputSchema: listCandidatesInput,
				annotations: {
					title: 'List Custom MCP Server Tool Candidates',
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: false,
				},
			},
			handler: async (input: ListCandidatesInput) =>
				await this.run(
					user,
					MCP_LIST_CUSTOM_MCP_SERVER_TOOL_CANDIDATES_TOOL_NAME,
					{
						serverId: input.serverId,
						projectId: input.projectId,
						kind: input.kind,
						includeUnusable: input.includeUnusable,
					},
					async () => {
						const { tools } = await this.loadServices();
						const projectId = await this.resolveProjectId(
							user,
							input.projectId,
							MCP_SERVER_ACTION_SCOPES.toolCandidates,
						);
						const limit = input.limit ?? CANDIDATE_LIMIT_DEFAULT;
						const includeUnusable = input.includeUnusable;

						if (input.kind === 'agent') {
							const all = await tools.listAgentCandidates(user, projectId, input.serverId);
							const needle = input.query?.trim().toLowerCase();
							const matching = needle
								? all.filter(({ name, description }) =>
										`${name}\n${description ?? ''}`.toLowerCase().includes(needle),
									)
								: all;
							let unusableLeftOut = 0;
							const filtered = matching.filter((candidate) => {
								if (candidate.reason === null || includeUnusable) return true;
								if (candidate.reason !== 'already_added') unusableLeftOut++;
								return false;
							});
							const candidates = filtered
								.slice(0, limit)
								.map(({ agentId, name, description, reason }) => ({
									agentId,
									name,
									description,
									reason,
								}));
							return {
								ok: true,
								kind: 'agent',
								candidates,
								more: filtered.length > limit,
								unusableLeftOut,
							};
						}

						const page = await tools.findCandidates(projectId, input.serverId, {
							query: input.query,
							limit,
							includeUnusable,
						});
						return {
							ok: true,
							kind: 'workflow',
							candidates: page.candidates,
							more: page.more,
							unusableLeftOut: page.unusable,
						};
					},
				),
		});

		registerTool({
			name: MCP_ADD_CUSTOM_MCP_SERVER_WORKFLOW_TOOLS_TOOL_NAME,
			config: {
				description: `Add one or more project workflows as tools on a custom MCP server. Each workflow must belong to the server project, start with a supported trigger (When Executed by Another Workflow, Webhook, Form Trigger, Chat Trigger, or Schedule Trigger), allow calls from other workflows, and be published (unless allowDraft=true). When adding a single workflow, you can set toolName, description, and inputDescriptions directly. ${DRAFT_NOTE}`,
				inputSchema: addWorkflowToolsInput,
				annotations: {
					title: 'Add Custom MCP Server Workflow Tools',
					readOnlyHint: false,
					destructiveHint: false,
					idempotentHint: false,
					openWorldHint: false,
				},
			},
			handler: async (input: AddWorkflowToolsInput) =>
				await this.run(
					user,
					MCP_ADD_CUSTOM_MCP_SERVER_WORKFLOW_TOOLS_TOOL_NAME,
					{
						serverId: input.serverId,
						projectId: input.projectId,
						workflowCount: input.workflowIds.length,
					},
					async () => {
						const hasCustomText = input.toolName !== undefined || input.description !== undefined;
						const dto = AddMcpServerToolsDto.parse({
							workflowIds: input.workflowIds,
							...(input.toolName !== undefined ? { toolName: input.toolName } : {}),
							...(input.description !== undefined ? { description: input.description } : {}),
							...(hasCustomText ? { draftSource: 'edited' } : {}),
							...(input.inputDescriptions !== undefined
								? { inputDescriptions: input.inputDescriptions }
								: {}),
						});
						const { tools } = await this.loadServices();
						const projectId = await this.resolveProjectId(
							user,
							input.projectId,
							MCP_SERVER_ACTION_SCOPES.addTools,
						);
						const added = await tools.addWorkflowTools(
							projectId,
							input.serverId,
							dto.workflowIds,
							actor,
							{
								allowDraft: input.allowDraft,
								...(dto.toolName !== undefined ? { toolName: dto.toolName } : {}),
								...(dto.description !== undefined ? { description: dto.description } : {}),
								...(dto.draftSource !== undefined ? { draftSource: dto.draftSource } : {}),
								...(dto.inputDescriptions !== undefined
									? { inputDescriptions: dto.inputDescriptions }
									: {}),
							},
						);
						return {
							ok: true,
							tools: added.map(formatTool),
						};
					},
				),
		});

		registerTool({
			name: MCP_ADD_CUSTOM_MCP_SERVER_AGENT_TOOL_NAME,
			config: {
				description: `Add a project Agent as a tool on a custom MCP server. The Agent must belong to the server project, not require human approvals, and be published (unless allowDraft=true). An agent tool exposes the fixed inputs message (required) and sessionId (optional). ${DRAFT_NOTE}`,
				inputSchema: addAgentToolInput,
				annotations: {
					title: 'Add Custom MCP Server Agent Tool',
					readOnlyHint: false,
					destructiveHint: false,
					idempotentHint: false,
					openWorldHint: false,
				},
			},
			handler: async (input: AddAgentToolInput) =>
				await this.run(
					user,
					MCP_ADD_CUSTOM_MCP_SERVER_AGENT_TOOL_NAME,
					{
						serverId: input.serverId,
						projectId: input.projectId,
						agentId: input.agentId,
					},
					async () => {
						const hasCustomText = input.toolName !== undefined || input.description !== undefined;
						const dto = AddMcpServerAgentToolDto.parse({
							agentId: input.agentId,
							...(input.toolName !== undefined ? { toolName: input.toolName } : {}),
							...(input.description !== undefined ? { description: input.description } : {}),
							...(hasCustomText ? { draftSource: 'edited' } : {}),
						});
						const { tools } = await this.loadServices();
						const projectId = await this.resolveProjectId(
							user,
							input.projectId,
							MCP_SERVER_ACTION_SCOPES.addTools,
						);
						const { agentId, ...options } = dto;
						const added = await tools.addAgentTool(
							user,
							projectId,
							input.serverId,
							agentId,
							actor,
							{ ...options, allowDraft: input.allowDraft ?? false },
						);
						return {
							ok: true,
							tool: formatTool(added),
						};
					},
				),
		});

		registerTool({
			name: MCP_ADD_CUSTOM_MCP_SERVER_NODE_TOOL_NAME,
			config: {
				description: `Add a single n8n node as a tool on a custom MCP server. Use search_nodes (with usage="agentTool"), get_node_types, and list_credentials first to build a valid node configuration with project credentials and $fromAI parameters. ${DRAFT_NOTE}`,
				inputSchema: addNodeToolInput,
				annotations: {
					title: 'Add Custom MCP Server Node Tool',
					readOnlyHint: false,
					destructiveHint: false,
					idempotentHint: false,
					openWorldHint: false,
				},
			},
			handler: async (input: AddNodeToolInput) =>
				await this.run(
					user,
					MCP_ADD_CUSTOM_MCP_SERVER_NODE_TOOL_NAME,
					{
						serverId: input.serverId,
						projectId: input.projectId,
						nodeType: input.node.nodeType,
					},
					async () => {
						const dto = AddMcpServerNodeToolDto.parse({ node: input.node });
						const { tools } = await this.loadServices();
						const projectId = await this.resolveProjectId(
							user,
							input.projectId,
							MCP_SERVER_ACTION_SCOPES.addTools,
						);
						const added = await tools.addNodeTool(user, projectId, input.serverId, dto.node, actor);
						return {
							ok: true,
							tool: formatTool(added),
						};
					},
				),
		});

		registerTool({
			name: MCP_UPDATE_CUSTOM_MCP_SERVER_TOOL_ITEM_NAME,
			config: {
				description: `Update a tool on a custom MCP server. For workflow or agent tools, pass toolName, description, and/or workflow trigger inputs (AI description/required or fixed values). For node tools, pass node to replace the node configuration. ${DRAFT_NOTE}`,
				inputSchema: updateToolInput,
				annotations: {
					title: 'Update Custom MCP Server Tool',
					readOnlyHint: false,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: false,
				},
			},
			handler: async (input: UpdateToolInput) =>
				await this.run(
					user,
					MCP_UPDATE_CUSTOM_MCP_SERVER_TOOL_ITEM_NAME,
					{
						serverId: input.serverId,
						projectId: input.projectId,
						toolId: input.toolId,
					},
					async () => {
						const hasTextOrInputs =
							input.toolName !== undefined ||
							input.description !== undefined ||
							input.inputs !== undefined;
						const hasNode = input.node !== undefined;
						if (hasNode && hasTextOrInputs) {
							throw new UserError(
								'Pass either node (for a node tool) or toolName, description, or inputs (for a workflow or agent tool), not both.',
							);
						}
						if (!hasNode && !hasTextOrInputs) {
							throw new UserError(
								'Pass at least one field to update: toolName, description, inputs, or node.',
							);
						}

						const { tools } = await this.loadServices();
						const projectId = await this.resolveProjectId(
							user,
							input.projectId,
							MCP_SERVER_ACTION_SCOPES.updateTool,
						);

						if (hasNode) {
							const dto = UpdateMcpServerNodeToolDto.parse({ node: input.node });
							const updated = await tools.updateNodeTool(
								user,
								projectId,
								input.serverId,
								input.toolId,
								dto.node,
								actor,
							);
							return { ok: true, tool: formatTool(updated) };
						}

						const dto = UpdateMcpServerToolDto.parse({
							...(input.toolName !== undefined ? { toolName: input.toolName } : {}),
							...(input.description !== undefined ? { description: input.description } : {}),
							...(input.inputs !== undefined ? { inputs: input.inputs } : {}),
						});
						const updated = await tools.updateTool(
							projectId,
							input.serverId,
							input.toolId,
							dto,
							actor,
							'edited',
						);
						return { ok: true, tool: formatTool(updated) };
					},
				),
		});

		registerTool({
			name: MCP_REMOVE_CUSTOM_MCP_SERVER_TOOL_NAME,
			config: {
				description: `Remove a tool from a custom MCP server. The underlying workflow or agent stays untouched. ${DRAFT_NOTE}`,
				inputSchema: removeToolInput,
				annotations: {
					title: 'Remove Custom MCP Server Tool',
					readOnlyHint: false,
					destructiveHint: true,
					idempotentHint: false,
					openWorldHint: false,
				},
			},
			handler: async (input: RemoveToolInput) =>
				await this.run(
					user,
					MCP_REMOVE_CUSTOM_MCP_SERVER_TOOL_NAME,
					{
						serverId: input.serverId,
						projectId: input.projectId,
						toolId: input.toolId,
					},
					async () => {
						const { tools } = await this.loadServices();
						const projectId = await this.resolveProjectId(
							user,
							input.projectId,
							MCP_SERVER_ACTION_SCOPES.removeTool,
						);
						await tools.removeTool(projectId, input.serverId, input.toolId, actor);
						return {
							ok: true,
							removed: true,
							serverId: input.serverId,
							toolId: input.toolId,
						};
					},
				),
		});
	}

	private async loadServices() {
		const { CustomMcpServersGate, McpServersService, McpServerToolsService } = await import(
			'@n8n/backend-module-mcp-servers'
		);
		await Container.get(CustomMcpServersGate).assertEnabled();
		return {
			servers: Container.get(McpServersService),
			tools: Container.get(McpServerToolsService),
		};
	}

	private async resolveProjectId(
		user: User,
		projectId: string | undefined,
		scope: Scope,
	): Promise<string> {
		const resolved =
			projectId ?? (await this.projectRepository.getPersonalProjectForUserOrFail(user.id)).id;
		await this.assertProjectScope(user, resolved, scope);
		return resolved;
	}

	private async assertProjectScope(user: User, projectId: string, scope: Scope): Promise<void> {
		if (!(await this.projectScopeService.hasScopes(user, projectId, [scope]))) {
			throw new ForbiddenError(
				'You do not have permission to perform this action on custom MCP servers in this project.',
			);
		}
	}

	private formatServer(server: McpServerResponse) {
		const baseUrl = this.urlService.getInstanceBaseUrl().replace(/\/+$/, '');
		// The URL serves the published slug. A draft URL change waits for the publish.
		const liveSlug = encodeURIComponent(server.publishedSlug ?? server.slug);
		return {
			id: server.id,
			projectId: server.projectId,
			projectName: server.project.name,
			projectType: server.project.type,
			name: server.name,
			slug: server.slug,
			description: server.description,
			publishState: server.publishState,
			serverUrl: `${baseUrl}/mcp-servers/${liveSlug}`,
			shareUrl: `${baseUrl}/mcp-share/${liveSlug}`,
			editorUrl: `${baseUrl}/projects/${encodeURIComponent(server.projectId)}/mcp-servers/${encodeURIComponent(server.id)}`,
			createdAt: server.createdAt,
			updatedAt: server.updatedAt,
		};
	}

	private formatServerListItem(server: McpServerListItem) {
		return {
			...this.formatServer(server),
			toolCount: server.toolCount,
			connectionCount: server.connectionCount,
		};
	}

	private async run(
		user: User,
		toolName: string,
		parameters: Record<string, unknown>,
		action: () => Promise<Record<string, unknown>>,
	) {
		const telemetryPayload: UserCalledMCPToolEventPayload = {
			user_id: user.id,
			tool_name: toolName,
			parameters,
		};
		try {
			const data = await action();
			telemetryPayload.results = { success: data.ok !== false };
			this.telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);
			return toolResult(data, data.ok === false);
		} catch (error) {
			const meta =
				toolName === MCP_PUBLISH_CUSTOM_MCP_SERVER_TOOL_NAME &&
				error instanceof ResponseError &&
				!error.metaIsInternal
					? error.meta
					: undefined;
			return trackAndReturnToolError(this.telemetry, telemetryPayload, error, (message) => ({
				ok: false,
				code: 'custom_mcp_server_tool_error',
				error: message,
				...(meta?.blockers !== undefined && { blockers: meta.blockers }),
				...(meta?.changeset !== undefined && { changeset: meta.changeset }),
			}));
		}
	}
}
