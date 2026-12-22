import type {
	McpServerAgentToolCandidate,
	McpServerChangeset,
	McpServerListItem,
	McpServerResponse,
	McpServerToolCandidate,
	McpServerToolDetailResponse,
	McpServerToolResponse,
} from '@n8n/api-types';
import {
	CustomMcpServersGate,
	McpServersService,
	McpServerToolsService,
} from '@n8n/backend-module-mcp-servers';
import type { ProjectScopeService, TelemetryProxy, UrlService } from '@n8n/backend-services';
import { Project, type ProjectRepository, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { ConflictError, NotFoundError, UnprocessableRequestError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { CUSTOM_MCP_SERVER_TOOLS } from '../mcp-scopes';
import { USER_CALLED_MCP_TOOL_EVENT } from '../mcp.constants';
import type { RegisterToolFn, ToolDefinition } from '../mcp.types';
import { shapeToStandardSchema } from '../tool-schema.util';
import { McpCustomServerToolsService } from '../tools/mcp-servers/custom-mcp-server-tools.service';

vi.mock('@n8n/backend-module-mcp-servers', () => ({
	CustomMcpServersGate: class CustomMcpServersGate {},
	McpServersService: class McpServersService {},
	McpServerToolsService: class McpServerToolsService {},
}));

type ToolResult = { structuredContent: Record<string, unknown>; isError?: boolean };
type Handler = (input: Record<string, unknown>, extra: unknown) => Promise<ToolResult>;

const SERVER_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a01';
const TOOL_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a02';
const PERSONAL_PROJECT_ID = 'personal-project-1';
const TEAM_PROJECT_ID = 'team-project-1';

const serverResponse: McpServerResponse = {
	id: SERVER_ID,
	projectId: TEAM_PROJECT_ID,
	project: { name: 'Sales', type: 'team' },
	name: 'Sales tools',
	slug: 'sales-tools',
	publishedSlug: 'sales-tools',
	description: 'Pipeline helpers for sales.',
	draftVersionId: '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a03',
	publishState: {
		status: 'published',
		hasPendingChanges: false,
		publishedVersionNumber: 1,
		draftVersionId: '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a03',
	},
	createdAt: '2026-11-24T10:00:00.000Z',
	updatedAt: '2026-11-24T11:00:00.000Z',
};

const listItem: McpServerListItem = {
	...serverResponse,
	toolCount: 2,
	fileCount: 0,
	connectionCount: 1,
};

const workflowTool: McpServerToolResponse = {
	id: TOOL_ID,
	serverId: SERVER_ID,
	kind: 'workflow',
	targetId: 'wf-1',
	toolName: 'get_pipeline',
	description: 'Returns open deals.',
	draftSource: 'edited',
	position: 0,
	brokenReason: null,
	unpublishedChange: null,
	createdAt: '2026-11-24T10:05:00.000Z',
	updatedAt: '2026-11-24T10:05:00.000Z',
};

const app = {
	id: 'pipeline',
	name: 'Pipeline',
	html: '<output>Deals</output>',
	entryToolIds: [TOOL_ID],
	appOnlyToolIds: [],
	sharedToolIds: [],
	samples: { get_pipeline: { data: [{ deals: 3 }] } },
};

const workflowToolDetail: McpServerToolDetailResponse = {
	...workflowTool,
	sourceName: 'Pipeline summary',
	inputs: [
		{ name: 'owner', type: 'string', mode: 'ai', description: 'Owner email', required: true },
	],
	outputs: [{ name: 'deals', type: 'number' }],
};

const agentTool: McpServerToolResponse = {
	...workflowTool,
	kind: 'agent',
	targetId: 'agent-1',
	toolName: 'sales_coach',
	description: 'Helps qualify deals.',
};

const nodeTool: McpServerToolResponse = {
	...workflowTool,
	kind: 'node',
	targetId: null,
	toolName: 'slack_post_message',
	description: 'Posts a Slack message.',
	nodeName: 'Slack Post Message',
	nodeType: 'n8n-nodes-base.slackTool',
};

describe('McpCustomServerToolsService', () => {
	const user = Object.assign(new User(), { id: 'user-1' });
	const actor = { userId: 'user-1', source: 'mcp' };
	const telemetry = mock<TelemetryProxy>();
	const projectScopeService = mock<ProjectScopeService>();
	const projectRepository = mock<ProjectRepository>();
	const urlService = mock<UrlService>();
	const servers = mock<McpServersService>();
	const serverTools = mock<McpServerToolsService>();
	const flagGate = mock<CustomMcpServersGate>();
	const service = new McpCustomServerToolsService(
		telemetry,
		projectScopeService,
		projectRepository,
		urlService,
	);

	let registered: Map<string, { definition: ToolDefinition; handler: Handler }>;

	const callTool = async (name: string, input: Record<string, unknown> = {}) => {
		const entry = registered.get(name);
		if (!entry) throw new Error(`Tool "${name}" is not registered`);
		return await entry.handler(input, {});
	};

	beforeEach(() => {
		vi.clearAllMocks();
		Container.set(McpServersService, servers);
		Container.set(McpServerToolsService, serverTools);
		Container.set(CustomMcpServersGate, flagGate);

		flagGate.assertEnabled.mockResolvedValue(undefined);
		projectScopeService.hasScopes.mockResolvedValue(true);
		projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
			Object.assign(new Project(), { id: PERSONAL_PROJECT_ID, type: 'personal' }),
		);
		urlService.getInstanceBaseUrl.mockReturnValue('https://n8n.example.com/');

		registered = new Map();
		const registerTool: RegisterToolFn = (tool) => {
			registered.set(tool.name, {
				definition: tool as unknown as ToolDefinition,
				handler: tool.handler as unknown as Handler,
			});
		};
		service.registerTools(registerTool, user);
	});

	it('registers exactly the custom MCP server tools of the scope map (drift guard)', () => {
		expect(new Set(registered.keys())).toEqual(CUSTOM_MCP_SERVER_TOOLS);
	});

	it('converts every tool input schema to JSON Schema Draft 2020-12 without throwing', () => {
		for (const [name, { definition }] of registered) {
			const shape = definition.config.inputSchema;
			if (!shape) throw new Error(`Missing input schema for ${name}`);
			const jsonSchema = shapeToStandardSchema(shape)['~standard'].jsonSchema.input({
				target: 'draft-2020-12',
			});
			expect(jsonSchema, name).toMatchObject({ type: 'object' });
		}
	});

	it('distinguishes draft edits from immediate deletion', () => {
		const draftNote = 'The change goes to the draft. Publish the server to make it live.';
		for (const name of [
			'create_custom_mcp_server',
			'update_custom_mcp_server',
			'add_custom_mcp_server_workflow_tools',
			'add_custom_mcp_server_agent_tool',
			'add_custom_mcp_server_node_tool',
			'update_custom_mcp_server_tool',
			'remove_custom_mcp_server_tool',
		]) {
			expect(registered.get(name)?.definition.config.description, name).toContain(draftNote);
		}
		const deletion = registered.get('delete_custom_mcp_server')?.definition.config.description;
		expect(deletion).toContain('immediately');
		expect(deletion).not.toContain(draftNote);
	});

	it.each([
		['publish_custom_mcp_server', false],
		['unpublish_custom_mcp_server', true],
	] as const)('requires approval and marks %s as a write', (name, destructiveHint) => {
		const config = registered.get(name)?.definition.config;
		expect(config?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint });
		expect(config?.description).toContain('explicit approval');
		expect(config?.description).toContain('changeset');
	});

	describe('list_custom_mcp_servers', () => {
		it('lists servers across all accessible projects when projectId is omitted', async () => {
			servers.listForUser.mockResolvedValue([listItem]);

			const result = await callTool('list_custom_mcp_servers', {});

			expect(result.isError).toBeUndefined();
			expect(servers.listForUser).toHaveBeenCalledWith(user);
			expect(projectScopeService.hasScopes).not.toHaveBeenCalled();
			expect(result.structuredContent).toEqual({
				ok: true,
				count: 1,
				servers: [
					{
						id: SERVER_ID,
						projectId: TEAM_PROJECT_ID,
						projectName: 'Sales',
						projectType: 'team',
						name: 'Sales tools',
						slug: 'sales-tools',
						description: 'Pipeline helpers for sales.',
						publishState: serverResponse.publishState,
						serverUrl: 'https://n8n.example.com/mcp-servers/sales-tools',
						shareUrl: 'https://n8n.example.com/mcp-share/sales-tools',
						editorUrl: `https://n8n.example.com/projects/${TEAM_PROJECT_ID}/mcp-servers/${SERVER_ID}`,
						toolCount: 2,
						connectionCount: 1,
						createdAt: serverResponse.createdAt,
						updatedAt: serverResponse.updatedAt,
					},
				],
			});
			expect(telemetry.track).toHaveBeenCalledWith(
				USER_CALLED_MCP_TOOL_EVENT,
				expect.objectContaining({
					user_id: 'user-1',
					tool_name: 'list_custom_mcp_servers',
					results: { success: true },
				}),
			);
		});

		it('checks mcpServer:list when filtering by projectId', async () => {
			servers.list.mockResolvedValue([listItem]);

			await callTool('list_custom_mcp_servers', { projectId: TEAM_PROJECT_ID });

			expect(projectScopeService.hasScopes).toHaveBeenCalledWith(user, TEAM_PROJECT_ID, [
				'mcpServer:list',
			]);
			expect(servers.list).toHaveBeenCalledWith(TEAM_PROJECT_ID, user);
		});

		it('returns an error when the user lacks mcpServer:list in the project', async () => {
			projectScopeService.hasScopes.mockResolvedValue(false);

			const result = await callTool('list_custom_mcp_servers', { projectId: TEAM_PROJECT_ID });

			expect(result.isError).toBe(true);
			expect(servers.list).not.toHaveBeenCalled();
		});
	});

	describe('get_custom_mcp_server', () => {
		const lifecycle = {
			apps: [app],
			publishState: { ...serverResponse.publishState, hasPendingChanges: true },
			serverUrl: 'https://n8n.example.com/mcp-servers/sales-tools',
			previewUrl: 'https://n8n.example.com/mcp-servers/revops/preview',
			changeset: {
				draftVersionId: serverResponse.draftVersionId,
				publishedVersionNumber: 1,
				name: { published: serverResponse.name, draft: serverResponse.name },
				slug: { published: 'sales-tools', draft: 'revops' },
				description: { published: serverResponse.description, draft: serverResponse.description },
				capabilities: [
					{
						key: TOOL_ID,
						kind: 'workflow',
						name: 'get_pipeline',
						previousName: null,
						change: 'added',
					},
				],
				appChanges: [
					{
						id: 'pipeline',
						name: 'Pipeline',
						change: 'added',
						after: { entry: ['get_pipeline'], appOnly: [], shared: [] },
					},
				],
				blockers: [
					{
						toolKey: TOOL_ID,
						toolName: 'get_pipeline',
						kind: 'workflow',
						targetId: 'wf-1',
						targetName: 'Pipeline summary',
						reason: 'not_published',
						brokenReason: 'not_published',
					},
				],
			} satisfies McpServerChangeset,
		};
		const details = { ...serverResponse, slug: 'revops', ...lifecycle };
		// The overview has no HTML and no sample data: one app can use 100,000 characters.
		const { html, samples: _samples, ...links } = app;
		const overview = {
			...lifecycle,
			apps: [{ ...links, sampleToolNames: ['get_pipeline'], htmlLength: html.length }],
		};

		it('returns the draft apps, tools, pending changes, blockers and both URLs in the personal project', async () => {
			servers.getWithChangeset.mockResolvedValue({ ...details, projectId: PERSONAL_PROJECT_ID });
			serverTools.listTools.mockResolvedValue([workflowTool]);

			const result = await callTool('get_custom_mcp_server', { serverId: SERVER_ID });

			expect(result.isError).toBeUndefined();
			expect(projectScopeService.hasScopes).toHaveBeenCalledWith(user, PERSONAL_PROJECT_ID, [
				'mcpServer:read',
			]);
			expect(servers.getWithChangeset).toHaveBeenCalledWith(PERSONAL_PROJECT_ID, SERVER_ID);
			expect(serverTools.listTools).toHaveBeenCalledWith(PERSONAL_PROJECT_ID, SERVER_ID);
			expect(result.structuredContent).toMatchObject({
				ok: true,
				server: { id: SERVER_ID, slug: 'revops', ...overview },
				tools: [{ id: TOOL_ID, toolName: 'get_pipeline', kind: 'workflow', targetId: 'wf-1' }],
			});
			expect(result.structuredContent).not.toHaveProperty('app');
			expect(JSON.stringify(result.structuredContent)).not.toContain(html);
		});

		it('reads the HTML and samples of one app with appId, without its inline base64 data', async () => {
			const photo = 'iVBORw0KGgo'.repeat(40);
			const withPhoto = { ...app, html: `<img src="data:image/png;base64,${photo}">` };
			servers.getWithChangeset.mockResolvedValue({ ...details, apps: [withPhoto] });
			serverTools.listTools.mockResolvedValue([workflowTool]);

			const result = await callTool('get_custom_mcp_server', {
				serverId: SERVER_ID,
				appId: 'pipeline',
			});

			expect(result.structuredContent).toMatchObject({
				app: {
					id: 'pipeline',
					html: expect.stringMatching(
						/^<img src="data:image\/png;base64,\[base64 [0-9a-f]{8}, 440 characters omitted\]">$/,
					),
					samples: app.samples,
				},
			});

			const missing = await callTool('get_custom_mcp_server', {
				serverId: SERVER_ID,
				appId: 'deals',
			});
			expect(missing.isError).toBe(true);
		});

		it('reads one tool detail when toolId is provided', async () => {
			servers.getWithChangeset.mockResolvedValue(details);
			serverTools.getToolDetail.mockResolvedValue(workflowToolDetail);

			const result = await callTool('get_custom_mcp_server', {
				serverId: SERVER_ID,
				projectId: TEAM_PROJECT_ID,
				toolId: TOOL_ID,
			});

			expect(result.isError).toBeUndefined();
			expect(serverTools.getToolDetail).toHaveBeenCalledWith(
				user,
				TEAM_PROJECT_ID,
				SERVER_ID,
				TOOL_ID,
			);
			expect(result.structuredContent).toMatchObject({
				ok: true,
				server: overview,
				tool: {
					id: TOOL_ID,
					sourceName: 'Pipeline summary',
					inputs: workflowToolDetail.inputs,
					outputs: workflowToolDetail.outputs,
				},
			});
		});
	});

	describe('create_custom_mcp_server', () => {
		it('derives the slug from name, defaults to personal project, and records source "mcp"', async () => {
			servers.create.mockResolvedValue({ ...serverResponse, projectId: PERSONAL_PROJECT_ID });

			const result = await callTool('create_custom_mcp_server', {
				name: 'Sales Tools',
				description: 'Pipeline helpers.',
			});

			expect(result.isError).toBeUndefined();
			expect(projectScopeService.hasScopes).toHaveBeenCalledWith(user, PERSONAL_PROJECT_ID, [
				'mcpServer:create',
			]);
			expect(servers.create).toHaveBeenCalledWith(
				PERSONAL_PROJECT_ID,
				expect.objectContaining({
					name: 'Sales Tools',
					slug: 'sales-tools',
					description: 'Pipeline helpers.',
				}),
				actor,
			);
			expect(result.structuredContent).toMatchObject({
				ok: true,
				server: {
					id: SERVER_ID,
					serverUrl: 'https://n8n.example.com/mcp-servers/sales-tools',
				},
			});
		});

		it('uses explicit projectId and slug when provided', async () => {
			servers.create.mockResolvedValue(serverResponse);

			await callTool('create_custom_mcp_server', {
				projectId: TEAM_PROJECT_ID,
				name: 'Sales',
				slug: 'custom-slug',
			});

			expect(projectScopeService.hasScopes).toHaveBeenCalledWith(user, TEAM_PROJECT_ID, [
				'mcpServer:create',
			]);
			expect(servers.create).toHaveBeenCalledWith(
				TEAM_PROJECT_ID,
				expect.objectContaining({ name: 'Sales', slug: 'custom-slug', description: '' }),
				actor,
			);
		});

		it('returns an error when name has no URL characters and slug is omitted', async () => {
			const result = await callTool('create_custom_mcp_server', { name: '!!!' });

			expect(result.isError).toBe(true);
			expect(result.structuredContent.error).toContain('Pass a slug');
			expect(servers.create).not.toHaveBeenCalled();
		});
	});

	describe('update_custom_mcp_server', () => {
		const other = {
			...app,
			id: 'forecast',
			name: 'Forecast',
			entryToolIds: ['7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a09'],
		};
		const callUpdate = async (input: Record<string, unknown>) => {
			const name = 'update_custom_mcp_server';
			const shape = registered.get(name)?.definition.config.inputSchema;
			if (!shape) throw new Error('Missing update tool schema');
			const parsed = await shapeToStandardSchema(shape)['~standard'].validate({
				projectId: TEAM_PROJECT_ID,
				serverId: SERVER_ID,
				...input,
			});
			if (parsed.issues) throw new Error(parsed.issues[0].message);
			return await callTool(name, parsed.value);
		};

		it('changes one place in the HTML of one app on the draft that it read, without publishing it', async () => {
			servers.get.mockResolvedValue({ ...serverResponse, apps: [other, app] });
			servers.update.mockResolvedValue(serverResponse);

			const result = await callUpdate({
				app: { id: 'pipeline', htmlEdits: [{ oldString: 'Deals', newString: 'Open deals' }] },
			});

			expect(result.structuredContent).toMatchObject({ ok: true, server: { id: SERVER_ID } });
			expect(servers.get).toHaveBeenCalledWith(TEAM_PROJECT_ID, SERVER_ID);
			expect(servers.update).toHaveBeenCalledWith(
				TEAM_PROJECT_ID,
				SERVER_ID,
				{
					apps: [other, { ...app, html: '<output>Open deals</output>' }],
					draftVersionId: serverResponse.draftVersionId,
				},
				actor,
			);
			expect(servers.publish).not.toHaveBeenCalled();
		});

		it('saves nothing and gives the reason when an HTML edit does not apply', async () => {
			servers.get.mockResolvedValue({ ...serverResponse, apps: [app] });

			const result = await callUpdate({
				app: { id: 'pipeline', htmlEdits: [{ oldString: 'Leads', newString: 'Open deals' }] },
			});

			expect(result.isError).toBe(true);
			expect(result.structuredContent.error).toContain('does not contain "Leads"');
			expect(servers.update).not.toHaveBeenCalled();
		});

		it('checks mcpServer:update and updates name, description, and slug', async () => {
			servers.update.mockResolvedValue({ ...serverResponse, slug: 'revops' });

			const result = await callTool('update_custom_mcp_server', {
				projectId: TEAM_PROJECT_ID,
				serverId: SERVER_ID,
				name: 'RevOps',
				slug: 'revops',
				expectedSlug: 'sales-tools',
			});

			expect(result.isError).toBeUndefined();
			expect(projectScopeService.hasScopes).toHaveBeenCalledWith(user, TEAM_PROJECT_ID, [
				'mcpServer:update',
			]);
			expect(servers.update).toHaveBeenCalledWith(
				TEAM_PROJECT_ID,
				SERVER_ID,
				expect.objectContaining({ name: 'RevOps', slug: 'revops', expectedSlug: 'sales-tools' }),
				actor,
			);
		});
	});

	describe('publish_custom_mcp_server', () => {
		it('publishes only the reviewed draft with the version label and the MCP actor', async () => {
			servers.publish.mockResolvedValue(serverResponse);

			const result = await callTool('publish_custom_mcp_server', {
				projectId: TEAM_PROJECT_ID,
				serverId: SERVER_ID,
				draftVersionId: serverResponse.draftVersionId,
				versionName: ' Sales v1 ',
				description: ' Expose pipeline summary. ',
			});

			expect(servers.publish).toHaveBeenCalledWith(
				TEAM_PROJECT_ID,
				SERVER_ID,
				{
					draftVersionId: serverResponse.draftVersionId,
					versionName: 'Sales v1',
					description: 'Expose pipeline summary.',
				},
				actor,
			);
			expect(result.structuredContent).toMatchObject({
				ok: true,
				server: { publishState: { status: 'published', publishedVersionNumber: 1 } },
			});
		});

		it.each([
			{
				ErrorType: UnprocessableRequestError,
				details: { blockers: [{ targetName: 'Pipeline summary', reason: 'not_published' }] },
			},
			{
				ErrorType: ConflictError,
				details: { changeset: { draftVersionId: 'new-draft', blockers: [] } },
			},
		])('returns the current publish details on $ErrorType.name', async ({ ErrorType, details }) => {
			servers.publish.mockRejectedValueOnce(
				new ErrorType('Review the draft', undefined, { ...details, unrelated: 'omit' }),
			);

			const result = await callTool('publish_custom_mcp_server', {
				serverId: SERVER_ID,
				draftVersionId: serverResponse.draftVersionId,
				versionName: 'Sales v1',
			});

			expect(result.isError).toBe(true);
			expect(result.structuredContent).toEqual({
				ok: false,
				code: 'custom_mcp_server_tool_error',
				error: 'Review the draft',
				...details,
			});
		});

		it.each([
			{ versionName: 'Sales v1' },
			{ versionName: 'Sales v1', draftVersionId: 'invalid' },
			{ draftVersionId: serverResponse.draftVersionId },
			{ draftVersionId: serverResponse.draftVersionId, versionName: ' ' },
		])('refuses an invalid draft ID or version name: %j', async (input) => {
			const result = await callTool('publish_custom_mcp_server', { serverId: SERVER_ID, ...input });

			expect(result.isError).toBe(true);
			expect(servers.publish).not.toHaveBeenCalled();
		});
	});

	describe('unpublish_custom_mcp_server', () => {
		it('takes the server offline and returns the updated publish state', async () => {
			servers.unpublish.mockResolvedValue({
				...serverResponse,
				publishedSlug: null,
				publishState: {
					...serverResponse.publishState,
					status: 'unpublished',
					publishedVersionNumber: null,
				},
			});

			const result = await callTool('unpublish_custom_mcp_server', {
				projectId: TEAM_PROJECT_ID,
				serverId: SERVER_ID,
			});

			expect(servers.unpublish).toHaveBeenCalledWith(TEAM_PROJECT_ID, SERVER_ID, actor);
			expect(result.structuredContent).toMatchObject({
				ok: true,
				server: { publishState: { status: 'unpublished', publishedVersionNumber: null } },
			});
		});
	});

	describe('delete_custom_mcp_server', () => {
		it('checks mcpServer:delete and deletes the server', async () => {
			servers.delete.mockResolvedValue(undefined);

			const result = await callTool('delete_custom_mcp_server', {
				projectId: TEAM_PROJECT_ID,
				serverId: SERVER_ID,
			});

			expect(result.isError).toBeUndefined();
			expect(projectScopeService.hasScopes).toHaveBeenCalledWith(user, TEAM_PROJECT_ID, [
				'mcpServer:delete',
			]);
			expect(servers.delete).toHaveBeenCalledWith(TEAM_PROJECT_ID, SERVER_ID, actor);
			expect(result.structuredContent).toEqual({
				ok: true,
				deleted: true,
				serverId: SERVER_ID,
				projectId: TEAM_PROJECT_ID,
			});
		});
	});

	describe('list_custom_mcp_server_tool_candidates', () => {
		it('lists workflow candidates by default', async () => {
			const candidate: McpServerToolCandidate = {
				workflowId: 'wf-1',
				name: 'Pipeline summary',
				description: 'Summarises open deals',
				reason: null,
			};
			serverTools.findCandidates.mockResolvedValue({
				candidates: [candidate],
				unusable: 2,
				more: false,
			});

			const result = await callTool('list_custom_mcp_server_tool_candidates', {
				projectId: TEAM_PROJECT_ID,
				serverId: SERVER_ID,
				kind: 'workflow',
				query: 'pipe',
				limit: 10,
				includeUnusable: false,
			});

			expect(result.isError).toBeUndefined();
			expect(projectScopeService.hasScopes).toHaveBeenCalledWith(user, TEAM_PROJECT_ID, [
				'mcpServer:update',
			]);
			expect(serverTools.findCandidates).toHaveBeenCalledWith(TEAM_PROJECT_ID, SERVER_ID, {
				query: 'pipe',
				limit: 10,
				includeUnusable: false,
			});
			expect(result.structuredContent).toEqual({
				ok: true,
				kind: 'workflow',
				candidates: [candidate],
				more: false,
				unusableLeftOut: 2,
			});
		});

		it('lists and filters agent candidates when kind is "agent"', async () => {
			const candidates: McpServerAgentToolCandidate[] = [
				{
					agentId: 'agent-1',
					name: 'Sales Coach',
					description: 'Qualifies leads',
					personalisation: null,
					reason: null,
				},
				{
					agentId: 'agent-2',
					name: 'Sales Draft',
					description: null,
					personalisation: null,
					reason: 'needs_approval',
				},
				{
					agentId: 'agent-3',
					name: 'Sales Added',
					description: null,
					personalisation: null,
					reason: 'already_added',
				},
				{
					agentId: 'agent-4',
					name: 'Support Bot',
					description: null,
					personalisation: null,
					reason: null,
				},
			];
			serverTools.listAgentCandidates.mockResolvedValue(candidates);

			const result = await callTool('list_custom_mcp_server_tool_candidates', {
				projectId: TEAM_PROJECT_ID,
				serverId: SERVER_ID,
				kind: 'agent',
				query: 'sales',
				limit: 50,
				includeUnusable: false,
			});

			expect(result.isError).toBeUndefined();
			expect(serverTools.listAgentCandidates).toHaveBeenCalledWith(
				user,
				TEAM_PROJECT_ID,
				SERVER_ID,
			);
			expect(result.structuredContent).toEqual({
				ok: true,
				kind: 'agent',
				candidates: [
					{
						agentId: 'agent-1',
						name: 'Sales Coach',
						description: 'Qualifies leads',
						reason: null,
					},
				],
				more: false,
				unusableLeftOut: 1,
			});
		});
	});

	describe('add_custom_mcp_server_workflow_tools', () => {
		it('adds workflows with custom fields and marks draftSource edited', async () => {
			serverTools.addWorkflowTools.mockResolvedValue([workflowTool]);

			const result = await callTool('add_custom_mcp_server_workflow_tools', {
				projectId: TEAM_PROJECT_ID,
				serverId: SERVER_ID,
				workflowIds: ['wf-1'],
				toolName: 'get_pipeline',
				description: 'Returns open deals.',
				inputDescriptions: { owner: 'Owner email' },
				allowDraft: false,
			});

			expect(result.isError).toBeUndefined();
			expect(projectScopeService.hasScopes).toHaveBeenCalledWith(user, TEAM_PROJECT_ID, [
				'mcpServer:update',
			]);
			expect(serverTools.addWorkflowTools).toHaveBeenCalledWith(
				TEAM_PROJECT_ID,
				SERVER_ID,
				['wf-1'],
				actor,
				{
					allowDraft: false,
					toolName: 'get_pipeline',
					description: 'Returns open deals.',
					draftSource: 'edited',
					inputDescriptions: { owner: 'Owner email' },
				},
			);
			expect(result.structuredContent).toMatchObject({
				ok: true,
				tools: [{ id: TOOL_ID, toolName: 'get_pipeline' }],
			});
		});
	});

	describe('add_custom_mcp_server_agent_tool', () => {
		it('adds an agent tool and checks mcpServer:update', async () => {
			serverTools.addAgentTool.mockResolvedValue(agentTool);

			const result = await callTool('add_custom_mcp_server_agent_tool', {
				projectId: TEAM_PROJECT_ID,
				serverId: SERVER_ID,
				agentId: 'agent-1',
				toolName: 'sales_coach',
				description: 'Helps qualify deals.',
			});

			expect(result.isError).toBeUndefined();
			expect(serverTools.addAgentTool).toHaveBeenCalledWith(
				user,
				TEAM_PROJECT_ID,
				SERVER_ID,
				'agent-1',
				actor,
				{
					toolName: 'sales_coach',
					description: 'Helps qualify deals.',
					draftSource: 'edited',
					allowDraft: false,
				},
			);
			expect(result.structuredContent).toMatchObject({
				ok: true,
				tool: { id: TOOL_ID, kind: 'agent', targetId: 'agent-1' },
			});
		});

		it('passes allowDraft=true to add an unpublished agent', async () => {
			serverTools.addAgentTool.mockResolvedValue(agentTool);

			await callTool('add_custom_mcp_server_agent_tool', {
				projectId: TEAM_PROJECT_ID,
				serverId: SERVER_ID,
				agentId: 'agent-1',
				allowDraft: true,
			});

			expect(serverTools.addAgentTool).toHaveBeenCalledWith(
				user,
				TEAM_PROJECT_ID,
				SERVER_ID,
				'agent-1',
				actor,
				{ allowDraft: true },
			);
		});
	});

	describe('add_custom_mcp_server_node_tool', () => {
		it('adds a node tool and returns nodeName and nodeType', async () => {
			serverTools.addNodeTool.mockResolvedValue(nodeTool);
			const node = {
				name: 'Slack Post Message',
				nodeType: 'n8n-nodes-base.slackTool',
				nodeTypeVersion: 2,
				nodeParameters: { channel: 'general' },
			};

			const result = await callTool('add_custom_mcp_server_node_tool', {
				projectId: TEAM_PROJECT_ID,
				serverId: SERVER_ID,
				node,
			});

			expect(result.isError).toBeUndefined();
			expect(serverTools.addNodeTool).toHaveBeenCalledWith(
				user,
				TEAM_PROJECT_ID,
				SERVER_ID,
				node,
				actor,
			);
			expect(result.structuredContent).toMatchObject({
				ok: true,
				tool: {
					id: TOOL_ID,
					kind: 'node',
					nodeName: 'Slack Post Message',
					nodeType: 'n8n-nodes-base.slackTool',
				},
			});
		});
	});

	describe('update_custom_mcp_server_tool', () => {
		it('updates workflow or agent tool text and inputs', async () => {
			serverTools.updateTool.mockResolvedValue(workflowTool);

			const result = await callTool('update_custom_mcp_server_tool', {
				projectId: TEAM_PROJECT_ID,
				serverId: SERVER_ID,
				toolId: TOOL_ID,
				toolName: 'get_pipeline',
				description: 'Updated description',
				inputs: {
					owner: { mode: 'ai', description: 'Owner email', required: true },
					region: { mode: 'fixed', value: 'EMEA' },
				},
			});

			expect(result.isError).toBeUndefined();
			expect(serverTools.updateTool).toHaveBeenCalledWith(
				TEAM_PROJECT_ID,
				SERVER_ID,
				TOOL_ID,
				expect.objectContaining({
					toolName: 'get_pipeline',
					description: 'Updated description',
					inputs: {
						owner: { mode: 'ai', description: 'Owner email', required: true },
						region: { mode: 'fixed', value: 'EMEA' },
					},
				}),
				actor,
				'edited',
			);
		});

		it('updates a node tool when node is provided', async () => {
			serverTools.updateNodeTool.mockResolvedValue(nodeTool);
			const node = {
				name: 'Slack Post Message',
				nodeType: 'n8n-nodes-base.slackTool',
				nodeTypeVersion: 2,
				nodeParameters: { channel: 'sales' },
			};

			const result = await callTool('update_custom_mcp_server_tool', {
				projectId: TEAM_PROJECT_ID,
				serverId: SERVER_ID,
				toolId: TOOL_ID,
				node,
			});

			expect(result.isError).toBeUndefined();
			expect(serverTools.updateNodeTool).toHaveBeenCalledWith(
				user,
				TEAM_PROJECT_ID,
				SERVER_ID,
				TOOL_ID,
				node,
				actor,
			);
		});

		it('rejects empty updates and mixed node + text updates', async () => {
			const empty = await callTool('update_custom_mcp_server_tool', {
				serverId: SERVER_ID,
				toolId: TOOL_ID,
			});
			expect(empty.isError).toBe(true);

			const mixed = await callTool('update_custom_mcp_server_tool', {
				serverId: SERVER_ID,
				toolId: TOOL_ID,
				toolName: 'renamed',
				node: {
					name: 'Slack',
					nodeType: 'n8n-nodes-base.slackTool',
					nodeTypeVersion: 2,
					nodeParameters: {},
				},
			});
			expect(mixed.isError).toBe(true);
			expect(serverTools.updateTool).not.toHaveBeenCalled();
			expect(serverTools.updateNodeTool).not.toHaveBeenCalled();
		});
	});

	describe('remove_custom_mcp_server_tool', () => {
		it('checks mcpServer:update and removes the tool', async () => {
			serverTools.removeTool.mockResolvedValue(undefined);

			const result = await callTool('remove_custom_mcp_server_tool', {
				projectId: TEAM_PROJECT_ID,
				serverId: SERVER_ID,
				toolId: TOOL_ID,
			});

			expect(result.isError).toBeUndefined();
			expect(projectScopeService.hasScopes).toHaveBeenCalledWith(user, TEAM_PROJECT_ID, [
				'mcpServer:update',
			]);
			expect(serverTools.removeTool).toHaveBeenCalledWith(
				TEAM_PROJECT_ID,
				SERVER_ID,
				TOOL_ID,
				actor,
			);
			expect(result.structuredContent).toEqual({
				ok: true,
				removed: true,
				serverId: SERVER_ID,
				toolId: TOOL_ID,
			});
		});
	});

	describe('project scope of each tool', () => {
		const node = {
			name: 'Slack Post Message',
			nodeType: 'n8n-nodes-base.slackTool',
			nodeTypeVersion: 2,
			nodeParameters: { channel: 'general' },
		};
		const server = { projectId: TEAM_PROJECT_ID, serverId: SERVER_ID };

		// Each handler passes its own scope, apart from the REST decorators.
		const cases: [string, string, Record<string, unknown>, () => unknown][] = [
			[
				'list_custom_mcp_servers',
				'mcpServer:list',
				{ projectId: TEAM_PROJECT_ID },
				() => servers.list,
			],
			['get_custom_mcp_server', 'mcpServer:read', server, () => servers.getWithChangeset],
			[
				'create_custom_mcp_server',
				'mcpServer:create',
				{ projectId: TEAM_PROJECT_ID, name: 'Sales tools' },
				() => servers.create,
			],
			[
				'update_custom_mcp_server',
				'mcpServer:update',
				{ ...server, name: 'Renamed' },
				() => servers.update,
			],
			[
				'publish_custom_mcp_server',
				'mcpServer:publish',
				{ ...server, draftVersionId: serverResponse.draftVersionId, versionName: 'Sales v1' },
				() => servers.publish,
			],
			['unpublish_custom_mcp_server', 'mcpServer:publish', server, () => servers.unpublish],
			['delete_custom_mcp_server', 'mcpServer:delete', server, () => servers.delete],
			[
				'list_custom_mcp_server_tool_candidates',
				'mcpServer:update',
				server,
				() => serverTools.findCandidates,
			],
			[
				'add_custom_mcp_server_workflow_tools',
				'mcpServer:update',
				{ ...server, workflowIds: ['wf-1'] },
				() => serverTools.addWorkflowTools,
			],
			[
				'add_custom_mcp_server_agent_tool',
				'mcpServer:update',
				{ ...server, agentId: 'agent-1' },
				() => serverTools.addAgentTool,
			],
			[
				'add_custom_mcp_server_node_tool',
				'mcpServer:update',
				{ ...server, node },
				() => serverTools.addNodeTool,
			],
			[
				'update_custom_mcp_server_tool',
				'mcpServer:update',
				{ ...server, toolId: TOOL_ID, toolName: 'renamed' },
				() => serverTools.updateTool,
			],
			[
				'remove_custom_mcp_server_tool',
				'mcpServer:update',
				{ ...server, toolId: TOOL_ID },
				() => serverTools.removeTool,
			],
		];

		it('covers every registered tool', () => {
			expect(new Set(cases.map(([name]) => name))).toEqual(CUSTOM_MCP_SERVER_TOOLS);
		});

		it.each(cases)('%s checks %s', async (name, scope, input) => {
			await callTool(name, input);

			expect(projectScopeService.hasScopes).toHaveBeenCalledWith(user, TEAM_PROJECT_ID, [scope]);
		});

		it.each(cases)(
			'%s refuses a user without the scope',
			async (name, _scope, input, moduleCall) => {
				projectScopeService.hasScopes.mockResolvedValue(false);

				const result = await callTool(name, input);

				expect(result.isError).toBe(true);
				expect(result.structuredContent).toMatchObject({ ok: false });
				expect(moduleCall()).not.toHaveBeenCalled();
			},
		);
	});

	it('refuses calls when the feature flag turns off before execution', async () => {
		flagGate.assertEnabled.mockRejectedValue(new NotFoundError('Not found'));

		const result = await callTool('list_custom_mcp_servers', {});

		expect(result.isError).toBe(true);
		expect(result.structuredContent).toMatchObject({
			ok: false,
			code: 'custom_mcp_server_tool_error',
			error: 'Not found',
		});
		expect(servers.listForUser).not.toHaveBeenCalled();
	});
});
