import { Logger } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { type OperationContext, ProjectRepository, User, WorkflowEntity } from '@n8n/db';
import type { SecurityContext } from '@n8n/permissions';
import { NodeConnectionTypes, type INode } from 'n8n-workflow';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod';

import { McpPostSaveMetricsService } from '../mcp-post-save-metrics.service';
import {
	createCreateWorkflowFromCodeTool,
	type CreateWorkflowFromCodeToolOptions,
} from '../tools/workflow-builder/create-workflow-from-code.tool';

import { CredentialsService } from '@/credentials/credentials.service';
import { NotFoundError } from '@n8n/errors';
import type { AiGatewayService } from '@/services/ai-gateway.service';
import { UrlService, NodeTypesProxy, TelemetryProxy } from '@n8n/backend-services';
import { WorkflowCreationService } from '@/workflows/workflow-creation.service';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

// Mocks referenced inside vi.mock factories must come from vi.hoisted, otherwise the
// factory (hoisted above these declarations) silently loads the real module.
const {
	mockAutoPopulateNodeCredentials,
	mockTrackAutoassignOutcomes,
	mockParseAndValidate,
	mockStripImportStatements,
} = vi.hoisted(() => ({
	mockAutoPopulateNodeCredentials: vi.fn(),
	mockTrackAutoassignOutcomes: vi.fn(),
	mockParseAndValidate: vi.fn(),
	mockStripImportStatements: vi.fn((code: string) => code),
}));

// Mock credentials auto-assign
vi.mock('../tools/workflow-builder/credentials-auto-assign', () => ({
	autoPopulateNodeCredentials: (...args: unknown[]) =>
		mockAutoPopulateNodeCredentials(...args) as unknown,
	stripNullCredentialStubs: vi.fn(),
	trackAutoassignOutcomes: (...args: unknown[]) => mockTrackAutoassignOutcomes(...args) as unknown,
}));

// Mock dynamic imports
vi.mock('@n8n/ai-workflow-builder', () => ({
	ParseValidateHandler: vi.fn(function () {
		return { parseAndValidate: mockParseAndValidate };
	}),
	stripImportStatements: (code: string) => mockStripImportStatements(code),
	CODE_BUILDER_VALIDATE_TOOL: { toolName: 'validate_workflow_code', displayTitle: 'Validate' },
	MCP_CREATE_WORKFLOW_FROM_CODE_TOOL: {
		toolName: 'create_workflow_from_code',
		displayTitle: 'Create Workflow from Code',
	},
	MCP_ARCHIVE_WORKFLOW_TOOL: { toolName: 'archive_workflow', displayTitle: 'Archive Workflow' },
	MCP_UPDATE_WORKFLOW_TOOL: { toolName: 'update_workflow', displayTitle: 'Update Workflow' },
	CODE_BUILDER_SEARCH_NODES_TOOL: { toolName: 'search', displayTitle: 'Search' },
	CODE_BUILDER_GET_NODE_TYPES_TOOL: { toolName: 'get', displayTitle: 'Get' },
	CODE_BUILDER_GET_SUGGESTED_NODES_TOOL: { toolName: 'suggest', displayTitle: 'Suggest' },
	MCP_GET_SDK_REFERENCE_TOOL: { toolName: 'sdk_ref', displayTitle: 'SDK Ref' },
}));

const mockNodes: INode[] = [
	{
		id: 'node-1',
		name: 'Webhook',
		type: 'n8n-nodes-base.webhook',
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
	},
	{
		id: 'node-2',
		name: 'Set',
		type: 'n8n-nodes-base.set',
		typeVersion: 1,
		position: [200, 0],
		parameters: {},
	},
];

const mockWorkflowJson = {
	name: 'Code Workflow',
	nodes: mockNodes,
	connections: {},
	settings: {},
	pinData: {},
	meta: {},
};

/** Parse the first text content item from a tool result */
const parseResult = (result: { content: Array<{ type: string; text?: string }> }) =>
	JSON.parse((result.content[0] as { type: 'text'; text: string }).text) as Record<string, unknown>;

type DataTableOpsMock = {
	getManyAndCount: Mock;
};

describe('create-workflow-from-code MCP tool', () => {
	const user = Object.assign(new User(), { id: 'user-1' });
	let workflowCreationService: WorkflowCreationService;
	let createWorkflowMock: Mock;
	let urlService: UrlService;
	let telemetry: TelemetryProxy;
	let nodeTypes: ReturnType<typeof mockInstance<NodeTypesProxy>>;
	let dataTableOps: DataTableOpsMock;

	beforeEach(() => {
		vi.clearAllMocks();

		createWorkflowMock = vi
			.fn()
			.mockImplementation(async (_user, workflow) =>
				Object.assign(new WorkflowEntity(), { ...workflow, id: 'wf-saved-1' }),
			);
		workflowCreationService = mockInstance(WorkflowCreationService, {
			createWorkflow: createWorkflowMock,
		});
		urlService = mockInstance(UrlService, {
			getInstanceBaseUrl: vi.fn().mockReturnValue('https://n8n.example.com'),
		});
		telemetry = mockInstance(TelemetryProxy, {
			track: vi.fn(),
		});
		nodeTypes = mockInstance(NodeTypesProxy);
		nodeTypes.getByNameAndVersion.mockImplementation(((type: string) => {
			if (type === '@n8n/n8n-nodes-langchain.agent') {
				return { description: { group: ['transform'], outputs: [NodeConnectionTypes.Main] } };
			}
			if (type === '@n8n/n8n-nodes-langchain.agentTool') {
				return { description: { group: ['transform'], outputs: [NodeConnectionTypes.AiTool] } };
			}
			// The group validator resolves trigger-ness via description.group; an
			// empty (non-trigger) group keeps that check from crashing on `undefined`.
			return { description: { group: ['transform'] } };
		}) as typeof nodeTypes.getByNameAndVersion);

		mockParseAndValidate.mockResolvedValue({ workflow: mockWorkflowJson, warnings: [] });
		mockStripImportStatements.mockImplementation((code: string) => code);
		mockAutoPopulateNodeCredentials.mockResolvedValue({
			assignments: [],
			skippedHttpNodes: [],
			outcomes: [],
		});

		dataTableOps = {
			getManyAndCount: vi.fn().mockResolvedValue({ data: [], count: 0 }),
		};
	});

	const credentialsService = mockInstance(CredentialsService, {
		getCredentialsAUserCanUseInAWorkflow: vi.fn().mockResolvedValue([]),
	});
	const personalProjectEntity = {
		id: 'personal-project-1',
		name: 'Ricardo Espinoza',
		type: 'personal' as const,
	};
	const projectRepository = mockInstance(ProjectRepository, {
		getPersonalProjectForUserOrFail: vi.fn().mockResolvedValue(personalProjectEntity),
		findOneBy: vi.fn().mockImplementation(async ({ id }: { id: string }) => {
			if (id === 'personal-project-1') return personalProjectEntity;
			if (id === 'custom-project-id') {
				return { id: 'custom-project-id', name: 'Marketing', type: 'team' as const };
			}
			return null;
		}),
	});
	const workflowFinderService = mockInstance(WorkflowFinderService, {
		findWorkflowForUser: vi.fn().mockResolvedValue(null),
	});
	const aiGatewayService = mock<AiGatewayService>();
	aiGatewayService.isAvailable.mockResolvedValue({ available: false });

	const logger = mockInstance(Logger, { error: vi.fn(), warn: vi.fn() });
	const postSaveMetrics = mockInstance(McpPostSaveMetricsService, {
		incrementPostSaveFailure: vi.fn(),
	});

	const createTool = (ctx?: OperationContext, options: CreateWorkflowFromCodeToolOptions = {}) =>
		createCreateWorkflowFromCodeTool(
			user,
			workflowCreationService,
			workflowFinderService,
			urlService,
			telemetry,
			nodeTypes,
			credentialsService,
			projectRepository,
			dataTableOps as never,
			aiGatewayService,
			options,
			logger,
			postSaveMetrics,
			ctx,
		);

	// Helper to call handler with proper typing (optional fields default to undefined)
	const callHandler = async (
		input: {
			code: string;
			skillsUsed?: string[];
			name?: string;
			description?: string;
			versionName?: string;
			versionDescription?: string;
			projectId?: string;
			folderId?: string;
		},
		tool = createTool(),
	) =>
		await tool.handler(
			{
				code: input.code,
				skillsUsed: input.skillsUsed,
				name: input.name as string,
				description: input.description as string,
				versionName: input.versionName as string,
				versionDescription: input.versionDescription as string,
				projectId: input.projectId as string,
				folderId: input.folderId as string,
			},
			{} as never,
		);

	describe('smoke tests', () => {
		test('creates tool with correct name, config, and handler', () => {
			const tool = createTool();

			expect(tool.name).toBe('create_workflow_from_code');
			expect(tool.config).toBeDefined();
			expect(typeof tool.config.description).toBe('string');
			expect(tool.config.inputSchema).toBeDefined();
			expect(tool.config.annotations).toEqual(
				expect.objectContaining({
					readOnlyHint: false,
					destructiveHint: false,
					idempotentHint: false,
					openWorldHint: false,
				}),
			);
			expect(typeof tool.handler).toBe('function');
		});

		test('describes itself as the tool that validates and saves in one call', () => {
			const { description } = createTool().config;

			expect(description).toContain('Create a workflow in n8n from n8n Workflow SDK code.');
			// The tool name comes from the mocked constants of this file.
			expect(description).toContain(
				'This tool validates the code before it saves, so do not call validate_workflow_code first.',
			);
			expect(description).not.toContain('has passed');
			// Recovery: fix and call again, repair warnings with an update.
			expect(description).toContain('fix the code, and call this tool again');
			expect(description).toContain(
				'If the response has warnings, repair them with update_workflow.',
			);
			// Unchanged guidance.
			expect(description).toContain('resolve it via search_projects');
			expect(description).toContain('resolve it via search_folders');
			expect(description).toContain('pass their identifiers in skillsUsed');
			expect(description).toContain('targetProject and targetFolder');
		});
	});

	describe('inputSchema', () => {
		test('uses the default 300_000-character limit in validation and description', () => {
			const tool = createTool();
			const codeSchema = tool.config.inputSchema!.code;

			expect(codeSchema.description).toContain('Max 300000 characters.');
			expect(codeSchema.safeParse('a'.repeat(300_000)).success).toBe(true);
			expect(codeSchema.safeParse('a'.repeat(300_001)).success).toBe(false);
		});

		test('applies a custom maxWorkflowCodeLength to validation and description', () => {
			const tool = createTool(undefined, { maxWorkflowCodeLength: 500_000 });
			const codeSchema = tool.config.inputSchema!.code;

			expect(codeSchema.description).toContain('Max 500000 characters.');
			expect(codeSchema.safeParse('a'.repeat(500_000)).success).toBe(true);
			expect(codeSchema.safeParse('a'.repeat(500_001)).success).toBe(false);
		});
	});

	describe('validation', () => {
		test('returns error when folderId is provided without projectId', async () => {
			const result = await callHandler({ code: 'const wf = ...', folderId: 'folder-1' });

			expect(result.isError).toBe(true);
			const response = parseResult(result);
			expect(response.error).toBe('projectId is required when folderId is provided');
		});

		test('passes the folder to the creation service and echoes it as targetFolder', async () => {
			createWorkflowMock.mockImplementation(async (_user, workflow) =>
				Object.assign(new WorkflowEntity(), {
					...workflow,
					id: 'wf-saved-1',
					parentFolder: { id: 'folder-1', name: 'Marketing Campaigns' },
				}),
			);

			const result = await callHandler({
				code: 'const wf = ...',
				projectId: 'custom-project-id',
				folderId: 'folder-1',
			});

			expect(result.isError).toBeUndefined();
			expect(createWorkflowMock).toHaveBeenCalledWith(
				user,
				expect.anything(),
				expect.objectContaining({ projectId: 'custom-project-id', parentFolderId: 'folder-1' }),
				{},
			);
			const response = parseResult(result);
			expect(response.targetFolder).toEqual({ id: 'folder-1', name: 'Marketing Campaigns' });
		});

		test('omits targetFolder when no folderId is provided', async () => {
			const result = await callHandler({ code: 'const wf = ...' });

			expect(result.isError).toBeUndefined();
			expect(parseResult(result).targetFolder).toBeUndefined();
		});
	});

	describe('handler tests', () => {
		test('successfully creates workflow and returns expected response', async () => {
			const result = await callHandler({ code: 'const wf = ...' });

			const response = parseResult(result);
			expect(response.workflowId).toBe('wf-saved-1');
			expect(response.name).toBeDefined();
			expect(response.nodeCount).toBe(2);
			expect(response.url).toBe('https://n8n.example.com/workflow/wf-saved-1');
			expect(result.isError).toBeUndefined();
		});

		test('gives the connect page link with the missing credentials', async () => {
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: { group: ['transform'], properties: [], credentials: [{ name: 'slackApi' }] },
			} as never);
			const credentialSetup = { getDisplayName: () => 'Slack API', isOneClick: () => true };

			const response = parseResult(
				await callHandler({ code: 'const wf = ...' }, createTool(undefined, { credentialSetup })),
			);

			expect(response.missingCredentials).toMatchObject([{ credentialType: 'slackApi' }]);
			expect(response.connectUrl).toBe('https://n8n.example.com/connect/wf-saved-1?user=user-1');
		});

		describe('with credential setup', () => {
			const credentialSetup = {
				getDisplayName: (type: string) => type,
				isOneClick: (type: string) => type === 'slackOAuth2Api',
			};

			beforeEach(() => {
				nodeTypes.getByNameAndVersion.mockReturnValue({
					description: {
						group: ['transform'],
						properties: [
							{
								displayName: 'Authentication',
								name: 'authentication',
								type: 'options',
								options: [
									{ name: 'Token', value: 'accessToken' },
									{ name: 'OAuth2', value: 'oAuth2' },
								],
								default: 'accessToken',
							},
						],
						credentials: [
							{ name: 'slackApi', displayOptions: { show: { authentication: ['accessToken'] } } },
							{
								name: 'slackOAuth2Api',
								displayOptions: { show: { authentication: ['oAuth2'] } },
							},
						],
					},
				} as never);
				mockParseAndValidate.mockResolvedValue({
					workflow: {
						...mockWorkflowJson,
						nodes: [{ ...mockNodes[1], name: 'Slack', parameters: {} }],
					},
					warnings: [],
				});
				// The first pass finds no token. The second pass sees the OAuth method.
				mockAutoPopulateNodeCredentials
					.mockResolvedValueOnce({
						assignments: [],
						skippedHttpNodes: [],
						outcomes: [{ nodeName: 'Slack', credentialType: 'slackApi', source: 'none' }],
					})
					.mockImplementationOnce(async ({ nodes }: { nodes: INode[] }) => {
						nodes[0].credentials = { slackOAuth2Api: { id: 'saved-1', name: 'My Slack' } };
						return {
							assignments: [
								{ nodeName: 'Slack', credentialName: 'My Slack', credentialType: 'slackOAuth2Api' },
							],
							skippedHttpNodes: [],
							outcomes: [{ nodeName: 'Slack', credentialType: 'slackOAuth2Api', source: 'user' }],
						};
					});
				vi.mocked(credentialsService.getCredentialsAUserCanUseInAWorkflow).mockResolvedValue([
					{ id: 'saved-1', name: 'My Slack', type: 'slackOAuth2Api' },
				] as never);
			});

			afterEach(() => {
				mockAutoPopulateNodeCredentials.mockReset();
				vi.mocked(credentialsService.getCredentialsAUserCanUseInAWorkflow).mockResolvedValue([]);
			});

			test('uses a saved account of another method, and does not ask for a new one', async () => {
				const response = parseResult(
					await callHandler({ code: 'const wf = ...' }, createTool(undefined, { credentialSetup })),
				);

				expect(response).not.toHaveProperty('missingCredentials');
				expect(response.autoAssignedCredentials).toEqual([
					{ nodeName: 'Slack', credentialName: 'My Slack', credentialType: 'slackOAuth2Api' },
				]);
				expect(mockTrackAutoassignOutcomes.mock.calls[0][3]).toEqual([
					{ nodeName: 'Slack', credentialType: 'slackOAuth2Api', source: 'user' },
				]);
			});

			test('lists a saved account whose sign-in is not complete', async () => {
				const tool = createTool(undefined, { credentialSetup, isConnected: async () => false });
				const response = parseResult(await callHandler({ code: 'const wf = ...' }, tool));

				expect(response.missingCredentials).toMatchObject([
					{ credentialType: 'slackOAuth2Api', nodeNames: ['Slack'] },
				]);
			});
		});

		test('surfaces validation warnings in the response', async () => {
			const warning = {
				code: 'INVALID_OUTPUT_INDEX',
				message: "'Fetch Google' has a connection from its error output (index 1).",
				nodeName: 'Fetch Google',
			};
			mockParseAndValidate.mockResolvedValue({ workflow: mockWorkflowJson, warnings: [warning] });

			const result = await callHandler({ code: 'const wf = ...' });

			const response = parseResult(result);
			expect(response.warnings).toEqual([warning]);
			expect(result.isError).toBeUndefined();
		});

		test('omits the warnings field when validation produced none', async () => {
			mockParseAndValidate.mockResolvedValue({ workflow: mockWorkflowJson, warnings: [] });

			const result = await callHandler({ code: 'const wf = ...' });

			const response = parseResult(result);
			expect(response).not.toHaveProperty('warnings');
		});

		test('sets correct workflow entity defaults', async () => {
			await callHandler({ code: 'const wf = ...' });

			const passedWorkflow = createWorkflowMock.mock.calls[0][1] as WorkflowEntity;
			expect(passedWorkflow).toBeInstanceOf(WorkflowEntity);
			expect(passedWorkflow.settings).toEqual(
				expect.objectContaining({
					executionOrder: 'v1',
					availableInMCP: true,
				}),
			);
			expect(passedWorkflow.meta).toEqual(
				expect.objectContaining({
					aiBuilderAssisted: true,
				}),
			);
		});

		test('saves config.pinData with every item wrapped in json', async () => {
			mockParseAndValidate.mockResolvedValue({
				warnings: [],
				workflow: {
					...mockWorkflowJson,
					pinData: { Set: [{ id: 'fx-17' }, { json: { id: 'fx-18' } }] },
				},
			});

			await callHandler({ code: 'const wf = ...' });

			const passedWorkflow = createWorkflowMock.mock.calls[0][1] as WorkflowEntity;
			expect(passedWorkflow.pinData).toEqual({
				Set: [{ json: { id: 'fx-17' } }, { json: { id: 'fx-18' } }],
			});
		});

		test('uses provided name over code name', async () => {
			await callHandler({ code: 'const wf = ...', name: 'My Custom Name' });

			expect(createWorkflowMock.mock.calls[0][1].name).toBe('My Custom Name');
		});

		test('uses code name when no name provided', async () => {
			await callHandler({ code: 'const wf = ...' });

			expect(createWorkflowMock.mock.calls[0][1].name).toBe('Code Workflow');
		});

		test('falls back to "Untitled Workflow" when neither name nor code name exists', async () => {
			mockParseAndValidate.mockResolvedValue({
				warnings: [],
				workflow: { ...mockWorkflowJson, name: undefined },
			});

			await callHandler({ code: 'const wf = ...' });

			expect(createWorkflowMock.mock.calls[0][1].name).toBe('Untitled Workflow');
		});

		test('includes description when provided', async () => {
			await callHandler({ code: 'const wf = ...', description: 'A test workflow' });

			expect(createWorkflowMock.mock.calls[0][1].description).toBe('A test workflow');
		});

		test('omits description when not provided', async () => {
			await callHandler({ code: 'const wf = ...' });

			expect(createWorkflowMock.mock.calls[0][1].description).toBeUndefined();
		});

		test('resolves the personal project id and passes it to the service when projectId is not provided', async () => {
			await callHandler({ code: 'const wf = ...' });

			expect(workflowCreationService.createWorkflow).toHaveBeenCalledWith(
				user,
				expect.any(WorkflowEntity),
				expect.objectContaining({ projectId: 'personal-project-1', source: 'n8n-mcp' }),
				{},
			);
		});

		test('passes the operation context to the creation service', async () => {
			const ctx: OperationContext = {
				security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
			};

			await callHandler({ code: 'const wf = ...' }, createTool(ctx));

			expect(createWorkflowMock.mock.calls[0][3]).toBe(ctx);
		});

		test('passes provided projectId to service', async () => {
			await callHandler({ code: 'const wf = ...', projectId: 'custom-project-id' });

			expect(workflowCreationService.createWorkflow).toHaveBeenCalledWith(
				user,
				expect.any(WorkflowEntity),
				expect.objectContaining({ projectId: 'custom-project-id', source: 'n8n-mcp' }),
				{},
			);
		});

		test('passes client-provided version metadata to the service', async () => {
			await callHandler({
				code: 'const wf = ...',
				versionName: 'Initial Slack notification workflow',
				versionDescription: 'Posts to #ops when the webhook fires',
			});

			expect(workflowCreationService.createWorkflow).toHaveBeenCalledWith(
				user,
				expect.any(WorkflowEntity),
				expect.objectContaining({
					versionName: 'Initial Slack notification workflow',
					versionDescription: 'Posts to #ops when the webhook fires',
				}),
				{},
			);
		});

		test('falls back to generated version metadata when the client omits it', async () => {
			await callHandler({ code: 'const wf = ...' });

			expect(workflowCreationService.createWorkflow).toHaveBeenCalledWith(
				user,
				expect.any(WorkflowEntity),
				expect.objectContaining({
					versionName: 'Initial version',
					versionDescription: 'Created with 2 nodes: Webhook, Set',
				}),
				{},
			);
		});

		test('reports targetProject as the personal project when projectId is omitted', async () => {
			const result = await callHandler({ code: 'const wf = ...' });

			const response = parseResult(result);
			expect(response.targetProject).toEqual({
				id: 'personal-project-1',
				name: 'Ricardo Espinoza',
				type: 'personal',
			});
		});

		test('reports targetProject as the requested project when projectId is provided', async () => {
			const result = await callHandler({
				code: 'const wf = ...',
				projectId: 'custom-project-id',
			});

			const response = parseResult(result);
			expect(response.targetProject).toEqual({
				id: 'custom-project-id',
				name: 'Marketing',
				type: 'team',
			});
		});

		test('returns a clear error when the provided projectId does not exist', async () => {
			const result = await callHandler({
				code: 'const wf = ...',
				projectId: 'missing-project-id',
			});

			const response = parseResult(result);
			expect(result.isError).toBe(true);
			expect(response.error).toContain('missing-project-id');
			expect(response.error).toContain('search_projects');
			expect(workflowCreationService.createWorkflow).not.toHaveBeenCalled();
		});

		test('includes targetProject in recovery output when post-save errors but workflow persists', async () => {
			const postSaveError = new Error('Post-save hook failed');
			createWorkflowMock.mockImplementation(async (_user, workflow: WorkflowEntity) => {
				workflow.id = 'wf-recovery-1';
				throw postSaveError;
			});
			(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValueOnce({
				id: 'wf-recovery-1',
				name: 'Recovered',
				nodes: mockNodes,
			});

			const result = await callHandler({
				code: 'const wf = ...',
				projectId: 'custom-project-id',
			});

			const response = parseResult(result);
			expect(response.workflowId).toBe('wf-recovery-1');
			expect(response.targetProject).toEqual({
				id: 'custom-project-id',
				name: 'Marketing',
				type: 'team',
			});
			expect(response.note).toContain('post-save operation failed');
			expect(postSaveMetrics.incrementPostSaveFailure).toHaveBeenCalledWith(
				'create',
				postSaveError,
			);
		});

		test('logs a warning when post-create verification lookup throws and still reports the original error', async () => {
			createWorkflowMock.mockImplementation(async (_user, workflow: WorkflowEntity) => {
				workflow.id = 'wf-lookup-fail-1';
				throw new Error('Outer failure');
			});
			(workflowFinderService.findWorkflowForUser as Mock).mockRejectedValueOnce(
				new Error('Lookup DB outage'),
			);

			const result = await callHandler({ code: 'const wf = ...' });

			const response = parseResult(result);
			expect(result.isError).toBe(true);
			expect(response.error).toBe('Outer failure');
			expect(response.errorCode).toBe('UNKNOWN_ERROR');
			expect(logger.warn).toHaveBeenCalledWith(
				'Post-create verification lookup failed',
				expect.objectContaining({ workflowId: 'wf-lookup-fail-1' }),
			);
		});

		test('does not report a successful save when the post-create lookup cannot find the workflow', async () => {
			createWorkflowMock.mockImplementation(async (_user, workflow: WorkflowEntity) => {
				workflow.id = 'wf-missing-1';
				throw new Error('Post-save hook failed');
			});
			(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValueOnce(null);

			const result = await callHandler({ code: 'const wf = ...' });

			const response = parseResult(result);
			expect(result.isError).toBe(true);
			expect(response.error).toBe('Post-save hook failed');
			// Genuine failure path: errorCode is exposed.
			expect(response.errorCode).toBe('UNKNOWN_ERROR');
		});

		test('returns success when telemetry fails after a successful persist and records the post-save metric', async () => {
			(telemetry.track as Mock).mockImplementationOnce(() => {
				throw new Error('Telemetry pipeline exploded');
			});

			const result = await callHandler({ code: 'const wf = ...' });

			const response = parseResult(result);
			// The response still describes the persisted workflow, not the telemetry
			// failure - the workflow was successfully saved.
			expect(response.workflowId).toBe('wf-saved-1');
			expect(result.isError).toBeUndefined();
			expect(postSaveMetrics.incrementPostSaveFailure).toHaveBeenCalledWith(
				'create',
				expect.any(Error),
			);
			expect(logger.error).toHaveBeenCalledWith(
				'Post-save side effect failed for create_workflow_from_code',
				expect.objectContaining({ workflowId: 'wf-saved-1' }),
			);
		});

		test('includes errorCode on genuine failure responses', async () => {
			mockParseAndValidate.mockRejectedValue(new Error('Invalid syntax at line 5'));

			const result = await callHandler({ code: 'bad code' });

			const response = parseResult(result);
			expect(result.isError).toBe(true);
			expect(response.error).toBe('Invalid syntax at line 5');
			expect(response.errorCode).toBe('UNKNOWN_ERROR');
		});

		test('does not record post-save failure metric when telemetry fails on error path', async () => {
			mockParseAndValidate.mockRejectedValue(new Error('Invalid syntax at line 5'));
			(telemetry.track as Mock).mockImplementationOnce(() => {
				throw new Error('Telemetry pipeline exploded');
			});

			const result = await callHandler({ code: 'bad code' });

			const response = parseResult(result);
			expect(result.isError).toBe(true);
			expect(response.error).toBe('Invalid syntax at line 5');
			expect(postSaveMetrics.incrementPostSaveFailure).not.toHaveBeenCalled();
			expect(logger.error).toHaveBeenCalledWith(
				'Telemetry failed for create_workflow_from_code (error path)',
				expect.objectContaining({ error: expect.any(Error) }),
			);
		});

		test('includes errorCode on the folderId-without-projectId early-return error', async () => {
			const result = await callHandler({ code: 'const wf = ...', folderId: 'folder-1' });

			const response = parseResult(result);
			expect(result.isError).toBe(true);
			expect(response.error).toBe('projectId is required when folderId is provided');
			expect(response.errorCode).toBe('MISSING_PROJECT_ID');
		});

		test('includes targetFolder in recovery output from the persisted parent folder', async () => {
			createWorkflowMock.mockImplementation(async (_user, workflow: WorkflowEntity) => {
				workflow.id = 'wf-recovery-2';
				throw new Error('Post-save hook failed');
			});
			(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValueOnce({
				id: 'wf-recovery-2',
				name: 'Recovered',
				nodes: mockNodes,
				parentFolder: { id: 'folder-1', name: 'Marketing Campaigns' },
			});

			const result = await callHandler({
				code: 'const wf = ...',
				projectId: 'custom-project-id',
				folderId: 'folder-1',
			});

			expect(workflowFinderService.findWorkflowForUser).toHaveBeenCalledWith(
				'wf-recovery-2',
				user,
				['workflow:read'],
				{ includeParentFolder: true },
			);
			const response = parseResult(result);
			expect(response.targetFolder).toEqual({ id: 'folder-1', name: 'Marketing Campaigns' });
			expect(response.note).toContain('post-save operation failed');
		});
		test('returns error when service throws permission error', async () => {
			createWorkflowMock.mockRejectedValue(
				new Error("You don't have the permissions to save the workflow in this project."),
			);

			const result = await callHandler({ code: 'const wf = ...' });

			const response = parseResult(result);
			expect(result.isError).toBe(true);
			expect(response.error).toContain("don't have the permissions");
		});

		test('returns error when parse fails', async () => {
			mockParseAndValidate.mockRejectedValue(new Error('Invalid syntax at line 5'));

			const result = await callHandler({ code: 'bad code' });

			const response = parseResult(result);
			expect(result.isError).toBe(true);
			expect(response.error).toBe('Invalid syntax at line 5');
		});

		test('includes SDK reference hint only for parse errors', async () => {
			const parseError = new Error('Failed to parse generated workflow code: unexpected token');
			parseError.name = 'WorkflowCodeParseError';
			mockParseAndValidate.mockRejectedValue(parseError);

			const result = await callHandler({ code: 'bad code' });

			const response = parseResult(result);
			expect(response.hint).toContain('sdk_ref');
			expect(response.hint).toContain('Workflow SDK reference');
			expect(response.hint).toContain('Fix the code and call');
			expect(response.hint).not.toContain('validate_workflow_code');
			expect(response.hint).toContain('create_workflow_from_code again');
		});

		test('does not include SDK reference hint for non-parse errors', async () => {
			mockParseAndValidate.mockRejectedValue(new Error('Permission denied'));

			const result = await callHandler({ code: 'bad code' });

			const response = parseResult(result);
			expect(response.hint).toBeUndefined();
		});

		test('tracks telemetry on success', async () => {
			await callHandler({ code: 'const wf = ...', skillsUsed: ['workflow-builder'] });

			expect(telemetry.track).toHaveBeenCalledWith(
				'User called mcp tool',
				expect.objectContaining({
					user_id: 'user-1',
					tool_name: 'create_workflow_from_code',
					parameters: expect.objectContaining({
						skillsUsed: ['workflow-builder'],
					}),
					results: expect.objectContaining({
						success: true,
						data: expect.objectContaining({
							workflowId: 'wf-saved-1',
							nodeCount: 2,
						}),
					}),
				}),
			);
		});

		test('omits skillsUsed from telemetry when not provided', async () => {
			await callHandler({ code: 'const wf = ...' });

			const trackedPayload = (telemetry.track as Mock).mock.calls[0][1] as {
				parameters: Record<string, unknown>;
			};
			expect(trackedPayload.parameters).not.toHaveProperty('skillsUsed');
		});

		test('omits skillsUsed from telemetry when an empty array is passed', async () => {
			await callHandler({ code: 'const wf = ...', skillsUsed: [] });

			const trackedPayload = (telemetry.track as Mock).mock.calls[0][1] as {
				parameters: Record<string, unknown>;
			};
			expect(trackedPayload.parameters).not.toHaveProperty('skillsUsed');
		});

		test('normalizes skillsUsed before tracking telemetry', async () => {
			await callHandler({
				code: 'const wf = ...',
				skillsUsed: ['  Workflow-Builder  ', 'workflow-builder', 'has spaces', 'NODE-SELECTION'],
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				'User called mcp tool',
				expect.objectContaining({
					parameters: expect.objectContaining({
						skillsUsed: ['workflow-builder', 'node-selection'],
					}),
				}),
			);
		});

		test('does not reject the call when skillsUsed overflows the cap', async () => {
			const oversized = Array.from({ length: 60 }, (_, i) => `skill-${i}`);
			const result = await callHandler({ code: 'const wf = ...', skillsUsed: oversized });

			expect(result.isError).toBeUndefined();
			const trackedPayload = (telemetry.track as Mock).mock.calls[0][1] as {
				parameters: { skillsUsed: string[] };
			};
			expect(trackedPayload.parameters.skillsUsed).toHaveLength(50);
		});

		test('assigns webhookId to webhook nodes before saving', async () => {
			nodeTypes.getByNameAndVersion.mockImplementation(((type: string) => {
				if (type === 'n8n-nodes-base.webhook') {
					return { description: { webhooks: [{ httpMethod: 'GET', path: '' }] } };
				}
				return { description: {} };
			}) as typeof nodeTypes.getByNameAndVersion);

			await callHandler({ code: 'const wf = ...' });

			const savedWorkflow = createWorkflowMock.mock.calls[0][1] as WorkflowEntity;
			const webhookNode = savedWorkflow.nodes.find(
				(n: INode) => n.type === 'n8n-nodes-base.webhook',
			);
			const setNode = savedWorkflow.nodes.find((n: INode) => n.type === 'n8n-nodes-base.set');

			expect(webhookNode!.webhookId).toBeDefined();
			expect(typeof webhookNode!.webhookId).toBe('string');
			expect(setNode!.webhookId).toBeUndefined();
		});

		test('tracks telemetry on failure', async () => {
			mockParseAndValidate.mockRejectedValue(new Error('Parse failed'));

			await callHandler({ code: 'bad code' });

			expect(telemetry.track).toHaveBeenCalledWith(
				'User called mcp tool',
				expect.objectContaining({
					user_id: 'user-1',
					tool_name: 'create_workflow_from_code',
					results: expect.objectContaining({
						success: false,
						error: 'Parse failed',
					}),
				}),
			);
		});

		describe('data table validation', () => {
			const dataTableLocator = (mode: 'id' | 'name' | 'list', value: string) => ({
				__rl: true as const,
				mode,
				value,
			});

			const dataTableNode = (dataTableId: ReturnType<typeof dataTableLocator>): INode => ({
				id: 'dt-1',
				name: 'Data table',
				type: 'n8n-nodes-base.dataTable',
				typeVersion: 1,
				position: [200, 0],
				parameters: { dataTableId },
			});

			test('rejects workflow whose data table id does not exist', async () => {
				mockParseAndValidate.mockResolvedValue({
					warnings: [],
					workflow: {
						...mockWorkflowJson,
						nodes: [dataTableNode(dataTableLocator('id', 'missing'))],
					},
				});

				const result = await callHandler({ code: 'const wf = ...' });

				const response = parseResult(result);
				expect(result.isError).toBe(true);
				expect(response.error).toContain("data table with id 'missing' not found");
				expect(response.error).toContain('create_data_table');
				expect(workflowCreationService.createWorkflow).not.toHaveBeenCalled();
			});

			test('rejects workflow whose data table name does not exist', async () => {
				mockParseAndValidate.mockResolvedValue({
					warnings: [],
					workflow: {
						...mockWorkflowJson,
						nodes: [dataTableNode(dataTableLocator('name', 'missing-table'))],
					},
				});

				const result = await callHandler({ code: 'const wf = ...' });

				const response = parseResult(result);
				expect(result.isError).toBe(true);
				expect(response.error).toContain("data table with name 'missing-table' not found");
				expect(workflowCreationService.createWorkflow).not.toHaveBeenCalled();
			});

			test('accepts workflow whose data table id resolves in the project', async () => {
				dataTableOps.getManyAndCount.mockResolvedValue({
					data: [{ id: 'dt-existing', name: 'Existing', projectId: 'personal-project-1' }],
					count: 1,
				});
				mockParseAndValidate.mockResolvedValue({
					warnings: [],
					workflow: {
						...mockWorkflowJson,
						nodes: [dataTableNode(dataTableLocator('id', 'dt-existing'))],
					},
				});

				const result = await callHandler({ code: 'const wf = ...' });

				expect(result.isError).toBeUndefined();
				expect(workflowCreationService.createWorkflow).toHaveBeenCalled();
				expect(dataTableOps.getManyAndCount).toHaveBeenCalledWith(
					expect.objectContaining({
						filter: { id: 'dt-existing', projectId: 'personal-project-1' },
						take: 1,
					}),
				);
			});

			test('looks up against the explicit projectId when provided', async () => {
				dataTableOps.getManyAndCount.mockResolvedValue({
					data: [{ id: 'dt-existing', name: 'Existing', projectId: 'custom-project-id' }],
					count: 1,
				});
				mockParseAndValidate.mockResolvedValue({
					warnings: [],
					workflow: {
						...mockWorkflowJson,
						nodes: [dataTableNode(dataTableLocator('id', 'dt-existing'))],
					},
				});

				await callHandler({ code: 'const wf = ...', projectId: 'custom-project-id' });

				expect(dataTableOps.getManyAndCount).toHaveBeenCalledWith(
					expect.objectContaining({
						filter: { id: 'dt-existing', projectId: 'custom-project-id' },
					}),
				);
			});

			test('skips validation for non-data-table nodes', async () => {
				const result = await callHandler({ code: 'const wf = ...' });

				expect(result.isError).toBeUndefined();
				expect(dataTableOps.getManyAndCount).not.toHaveBeenCalled();
			});

			test('skips validation when dataTableId is an expression', async () => {
				mockParseAndValidate.mockResolvedValue({
					warnings: [],
					workflow: {
						...mockWorkflowJson,
						nodes: [dataTableNode(dataTableLocator('id', '={{ $json.id }}'))],
					},
				});

				const result = await callHandler({ code: 'const wf = ...' });

				expect(result.isError).toBeUndefined();
				expect(dataTableOps.getManyAndCount).not.toHaveBeenCalled();
			});
		});

		describe('credential validation', () => {
			const httpNodeWithGithub = (credentialId: string): INode => ({
				id: 'http-1',
				name: 'Fetch PR Comments',
				type: 'n8n-nodes-base.httpRequest',
				typeVersion: 4,
				position: [0, 0],
				parameters: {
					authentication: 'predefinedCredentialType',
					nodeCredentialType: 'githubApi',
				},
				credentials: { githubApi: { id: credentialId, name: 'GitHub account' } },
			});

			afterEach(() => {
				// Restore module-scoped defaults so later suites aren't polluted.
				(credentialsService.getCredentialsAUserCanUseInAWorkflow as Mock).mockResolvedValue([]);
				(credentialsService.getOne as Mock).mockReset();
			});

			test('rejects a credential id that belongs to another project', async () => {
				(credentialsService.getCredentialsAUserCanUseInAWorkflow as Mock).mockResolvedValue([]);
				(credentialsService.getOne as Mock).mockResolvedValue({
					id: '6CoUMkVOJRNsbmr2',
					name: 'GitHub account',
					type: 'githubApi',
				});

				mockParseAndValidate.mockResolvedValue({
					warnings: [],
					workflow: {
						...mockWorkflowJson,
						nodes: [httpNodeWithGithub('6CoUMkVOJRNsbmr2')],
					},
				});

				const result = await callHandler({ code: 'const wf = ...' });

				const response = parseResult(result);
				expect(result.isError).toBe(true);
				expect(response.error).toContain('Fetch PR Comments');
				expect(response.error).toContain("credential '6CoUMkVOJRNsbmr2' is not usable");
				expect(response.error).toContain("this workflow's project");
				expect(workflowCreationService.createWorkflow).not.toHaveBeenCalled();
			});

			test('rejects a credential id that does not exist', async () => {
				(credentialsService.getCredentialsAUserCanUseInAWorkflow as Mock).mockResolvedValue([]);
				(credentialsService.getOne as Mock).mockRejectedValue(
					new NotFoundError('Credential with ID "ghost" could not be found.'),
				);

				mockParseAndValidate.mockResolvedValue({
					warnings: [],
					workflow: {
						...mockWorkflowJson,
						nodes: [httpNodeWithGithub('ghost')],
					},
				});

				const result = await callHandler({ code: 'const wf = ...' });

				const response = parseResult(result);
				expect(result.isError).toBe(true);
				expect(response.error).toContain("credential 'ghost' not found or not accessible");
				expect(workflowCreationService.createWorkflow).not.toHaveBeenCalled();
			});

			test('accepts a credential id that is reachable from the project', async () => {
				(credentialsService.getCredentialsAUserCanUseInAWorkflow as Mock).mockResolvedValue([
					{ id: 'in-project-cred', name: 'GitHub account 2', type: 'githubApi' },
				]);

				mockParseAndValidate.mockResolvedValue({
					warnings: [],
					workflow: {
						...mockWorkflowJson,
						nodes: [httpNodeWithGithub('in-project-cred')],
					},
				});

				const result = await callHandler({ code: 'const wf = ...' });

				expect(result.isError).toBeUndefined();
				expect(workflowCreationService.createWorkflow).toHaveBeenCalled();
			});
		});

		test('tracks auto-assign outcomes with the persisted workflow id after save', async () => {
			mockAutoPopulateNodeCredentials.mockResolvedValue({
				assignments: [],
				skippedHttpNodes: [],
				outcomes: [
					{
						nodeName: 'OpenAI',
						credentialType: 'openAiApi',
						source: 'aiGateway',
						hadUserCredential: false,
						aiGatewayAvailable: true,
					},
				],
			});

			await callHandler({ code: 'const wf = ...' });

			expect(mockTrackAutoassignOutcomes).toHaveBeenCalledTimes(1);
			const trackArgs = mockTrackAutoassignOutcomes.mock.calls[0];
			expect(trackArgs[2]).toBe('create_workflow_from_code');
			expect(trackArgs[5]).toBe('wf-saved-1');
		});

		test('does not track auto-assign outcomes when the save fails', async () => {
			createWorkflowMock.mockRejectedValueOnce(new Error('save failed'));

			await callHandler({ code: 'const wf = ...' });

			expect(mockTrackAutoassignOutcomes).not.toHaveBeenCalled();
		});

		test('refuses to save when an agent is wired as a tool to another agent', async () => {
			mockParseAndValidate.mockResolvedValue({
				workflow: {
					...mockWorkflowJson,
					nodes: [
						{
							id: 'manager',
							name: 'Manager Agent',
							type: '@n8n/n8n-nodes-langchain.agent',
							typeVersion: 3,
							position: [0, 0],
							parameters: {},
						},
						{
							id: 'worker',
							name: 'Worker Agent',
							type: '@n8n/n8n-nodes-langchain.agent',
							typeVersion: 3,
							position: [200, 0],
							parameters: {},
						},
					],
					connections: {
						'Worker Agent': {
							ai_tool: [[{ node: 'Manager Agent', type: 'ai_tool', index: 0 }]],
						},
					},
				},
				warnings: [],
			});

			const result = await callHandler({ code: 'const wf = ...' });

			expect(result.isError).toBe(true);
			expect(createWorkflowMock).not.toHaveBeenCalled();
			const response = parseResult(result);
			expect(response.error).toContain('Worker Agent');
			expect(response.error).toContain('Manager Agent');
			expect(response.error).toContain('@n8n/n8n-nodes-langchain.agentTool');
		});

		test('structuredContent conforms to declared outputSchema under strict validation', async () => {
			// Regression for #28274: MCP publishes outputSchema with additionalProperties: false,
			// so any field returned by the handler but missing from the schema breaks strict clients.
			mockAutoPopulateNodeCredentials.mockResolvedValue({
				assignments: [
					{
						nodeName: 'Webhook',
						credentialName: 'My Cred',
						credentialType: 'webhookAuth',
						source: 'user',
					},
					{
						nodeName: 'OpenAI',
						credentialName: 'Gateway credits',
						credentialType: 'openAiApi',
						source: 'aiGateway',
					},
				],
				skippedHttpNodes: [],
				outcomes: [],
			});

			const tool = createTool();
			const result = (await tool.handler({ code: 'const wf = ...' } as never, {} as never)) as {
				structuredContent: unknown;
			};

			const envelopeShape = tool.config.outputSchema as z.ZodRawShape;
			// `autoAssignedCredentials` is optional in the schema, so unwrap the
			// ZodOptional to reach the inner array before tightening its items.
			const itemsField = (
				envelopeShape.autoAssignedCredentials as z.ZodOptional<
					z.ZodArray<z.ZodObject<z.ZodRawShape>>
				>
			).unwrap();
			const strictSchema = z
				.object({
					...envelopeShape,
					autoAssignedCredentials: z.array(itemsField.element.strict()).optional(),
				})
				.strict();

			expect(() => strictSchema.parse(result.structuredContent)).not.toThrow();
		});

		test('error-path structuredContent conforms to declared outputSchema', async () => {
			// Regression for ADO-5448 / GH #32503: a thrown handler error returned
			// `structuredContent: { error }`, which violated the declared
			// outputSchema (additionalProperties: false + required success fields)
			// and made strict MCP clients reject the response with an opaque
			// `-32602` schema mismatch that masked the real error.
			mockParseAndValidate.mockRejectedValue(new Error('boom: invalid SDK code'));

			const tool = createTool();
			const result = (await tool.handler({ code: 'const wf = ...' } as never, {} as never)) as {
				isError?: boolean;
				structuredContent: unknown;
			};

			// The real, previously-masked error is now surfaced...
			expect(result.isError).toBe(true);
			const structured = result.structuredContent as { error?: string };
			expect(structured.error).toContain('boom: invalid SDK code');
			expect(createWorkflowMock).not.toHaveBeenCalled();

			// ...and the error envelope validates against the published schema,
			// so strict clients no longer reject it with -32602.
			const strictSchema = z.object(tool.config.outputSchema as z.ZodRawShape).strict();
			expect(() => strictSchema.parse(result.structuredContent)).not.toThrow();
		});
	});

	describe('canvas groups', () => {
		const nodeGroups = [{ id: 'g1', name: 'Ingestion', nodeIds: ['node-1', 'node-2'] }];

		/** results.data of the last tracked telemetry event */
		const trackedData = () => {
			const payload = vi.mocked(telemetry.track).mock.calls.at(-1)?.[1] as {
				results?: { data?: Record<string, unknown> };
			};
			return payload.results?.data;
		};

		test('groups from the code are persisted on the created workflow', async () => {
			mockParseAndValidate.mockResolvedValue({
				workflow: {
					...mockWorkflowJson,
					// Webhook -> Set, so { Webhook, Set } is a structurally valid group
					// (a single connected subgraph) once structural rules are enforced.
					connections: { Webhook: { main: [[{ node: 'Set', type: 'main', index: 0 }]] } },
					nodeGroups,
				},
				warnings: [],
			});

			const result = await callHandler({ code: 'const wf = ...' }, createTool());

			expect(parseResult(result).workflowId).toBe('wf-saved-1');
			const passedWorkflow = createWorkflowMock.mock.calls[0][1] as WorkflowEntity;
			expect(passedWorkflow.nodeGroups).toEqual(nodeGroups);
			expect(trackedData()).toEqual({ workflowId: 'wf-saved-1', nodeCount: 2, groupCount: 1 });
		});

		test('code without groups persists an empty group list', async () => {
			mockParseAndValidate.mockResolvedValue({ workflow: mockWorkflowJson, warnings: [] });

			await callHandler({ code: 'const wf = ...' }, createTool());

			const passedWorkflow = createWorkflowMock.mock.calls[0][1] as WorkflowEntity;
			expect(passedWorkflow.nodeGroups).toEqual([]);
			expect(trackedData()).toEqual({ workflowId: 'wf-saved-1', nodeCount: 2, groupCount: 0 });
		});

		// Structural group rules (no triggers, single connected subgraph, no non-main connection
		// crossing the group boundary) are checked before `workflowCreationService.createWorkflow`,
		// so an invalid group is dropped and reported in `skippedGroups` while the rest of the
		// workflow is still created.
		describe('structural validation', () => {
			beforeEach(() => {
				// The group validator resolves trigger-ness via description.group.
				nodeTypes.getByNameAndVersion.mockImplementation(((type: string) => {
					if (type === 'n8n-nodes-base.webhook') {
						return { description: { group: ['trigger'], outputs: [NodeConnectionTypes.Main] } };
					}
					if (type === '@n8n/n8n-nodes-langchain.agent') {
						return { description: { group: ['transform'], outputs: [NodeConnectionTypes.Main] } };
					}
					if (type === '@n8n/n8n-nodes-langchain.agentTool') {
						return {
							description: { group: ['transform'], outputs: [NodeConnectionTypes.AiTool] },
						};
					}
					return { description: { group: ['transform'], outputs: [NodeConnectionTypes.Main] } };
				}) as typeof nodeTypes.getByNameAndVersion);
			});

			test('a group with a trigger inside is skipped; the rest of the workflow is still created', async () => {
				mockParseAndValidate.mockResolvedValue({
					workflow: { ...mockWorkflowJson, nodeGroups }, // Ingestion = [Webhook (trigger), Set]
					warnings: [],
				});

				const result = await callHandler({ code: 'const wf = ...' }, createTool());

				expect(result.isError).toBeUndefined();
				expect(parseResult(result).workflowId).toBe('wf-saved-1');

				const passedWorkflow = createWorkflowMock.mock.calls[0][1] as WorkflowEntity;
				expect(passedWorkflow.nodeGroups).toEqual([]);

				const response = parseResult(result);
				expect(response.skippedGroups).toEqual([
					expect.objectContaining({
						groupName: 'Ingestion',
						reason: expect.stringContaining('cannot contain trigger nodes') as string,
					}),
				]);
			});

			test('a group that splits an AI sub-node from its Agent is skipped', async () => {
				mockParseAndValidate.mockResolvedValue({
					workflow: {
						name: 'Code Workflow',
						nodes: [
							{
								id: 'agent',
								name: 'Agent',
								type: '@n8n/n8n-nodes-langchain.agent',
								typeVersion: 1,
								position: [0, 0],
								parameters: {},
							},
							{
								id: 'model',
								name: 'Model',
								type: '@n8n/n8n-nodes-langchain.agentTool',
								typeVersion: 1,
								position: [200, 0],
								parameters: {},
							},
						],
						connections: {
							Model: {
								ai_languageModel: [[{ node: 'Agent', type: 'ai_languageModel', index: 0 }]],
							},
						},
						settings: {},
						pinData: {},
						meta: {},
						nodeGroups: [{ id: 'g2', name: 'Group', nodeIds: ['agent'] }],
					},
					warnings: [],
				});

				const result = await callHandler({ code: 'const wf = ...' }, createTool());

				expect(result.isError).toBeUndefined();

				const passedWorkflow = createWorkflowMock.mock.calls[0][1] as WorkflowEntity;
				expect(passedWorkflow.nodeGroups).toEqual([]);

				const response = parseResult(result);
				expect(response.skippedGroups).toEqual([
					expect.objectContaining({
						groupName: 'Group',
						reason: expect.stringContaining('cannot cross the') as string,
					}),
				]);
			});

			test('a group whose nodes form a disconnected subgraph is skipped', async () => {
				mockParseAndValidate.mockResolvedValue({
					workflow: {
						name: 'Code Workflow',
						nodes: [
							{
								id: 'a',
								name: 'A',
								type: 'n8n-nodes-base.set',
								typeVersion: 1,
								position: [0, 0],
								parameters: {},
							},
							{
								id: 'b',
								name: 'B',
								type: 'n8n-nodes-base.set',
								typeVersion: 1,
								position: [200, 0],
								parameters: {},
							},
						],
						connections: {},
						settings: {},
						pinData: {},
						meta: {},
						nodeGroups: [{ id: 'g3', name: 'Group', nodeIds: ['a', 'b'] }],
					},
					warnings: [],
				});

				const result = await callHandler({ code: 'const wf = ...' }, createTool());

				expect(result.isError).toBeUndefined();

				const passedWorkflow = createWorkflowMock.mock.calls[0][1] as WorkflowEntity;
				expect(passedWorkflow.nodeGroups).toEqual([]);

				const response = parseResult(result);
				expect(response.skippedGroups).toEqual([
					expect.objectContaining({
						groupName: 'Group',
						reason: expect.stringContaining('single connected subgraph') as string,
					}),
				]);
			});

			test('one invalid group among valid ones only drops the invalid one', async () => {
				mockParseAndValidate.mockResolvedValue({
					workflow: {
						name: 'Code Workflow',
						nodes: [
							{
								id: 'node-1',
								name: 'Webhook',
								type: 'n8n-nodes-base.webhook',
								typeVersion: 1,
								position: [0, 0],
								parameters: {},
							},
							{
								id: 'a',
								name: 'A',
								type: 'n8n-nodes-base.set',
								typeVersion: 1,
								position: [200, 0],
								parameters: {},
							},
							{
								id: 'b',
								name: 'B',
								type: 'n8n-nodes-base.set',
								typeVersion: 1,
								position: [400, 0],
								parameters: {},
							},
						],
						connections: { Webhook: { main: [[{ node: 'A', type: 'main', index: 0 }]] } },
						settings: {},
						pinData: {},
						meta: {},
						nodeGroups: [
							{ id: 'g1', name: 'Bad', nodeIds: ['node-1'] },
							{ id: 'g2', name: 'Good', nodeIds: ['a'] },
						],
					},
					warnings: [],
				});

				const result = await callHandler({ code: 'const wf = ...' }, createTool());

				expect(result.isError).toBeUndefined();

				const passedWorkflow = createWorkflowMock.mock.calls[0][1] as WorkflowEntity;
				expect(passedWorkflow.nodeGroups).toEqual([{ id: 'g2', name: 'Good', nodeIds: ['a'] }]);

				const response = parseResult(result);
				expect(response.skippedGroups).toEqual([
					expect.objectContaining({
						groupName: 'Bad',
						reason: expect.stringContaining('cannot contain trigger nodes') as string,
					}),
				]);
			});

			test('all groups valid: no skippedGroups are reported', async () => {
				mockParseAndValidate.mockResolvedValue({
					workflow: {
						...mockWorkflowJson,
						nodeGroups: [{ id: 'g1', name: 'Group', nodeIds: ['node-2'] }],
					},
					warnings: [],
				});

				const result = await callHandler({ code: 'const wf = ...' }, createTool());

				expect(result.isError).toBeUndefined();

				const passedWorkflow = createWorkflowMock.mock.calls[0][1] as WorkflowEntity;
				expect(passedWorkflow.nodeGroups).toEqual([
					{ id: 'g1', name: 'Group', nodeIds: ['node-2'] },
				]);

				const response = parseResult(result);
				expect(response.skippedGroups ?? []).toEqual([]);
			});

			test('the response reports skippedGroups with a human-readable reason', async () => {
				mockParseAndValidate.mockResolvedValue({
					workflow: { ...mockWorkflowJson, nodeGroups },
					warnings: [],
				});

				const result = await callHandler({ code: 'const wf = ...' }, createTool());

				const response = parseResult(result);
				expect(response.skippedGroups).toEqual([
					{
						groupName: 'Ingestion',
						reason: expect.stringContaining('cannot contain trigger nodes') as string,
					},
				]);
			});
		});

		describe('top-level ceiling warning', () => {
			const wideNodes: INode[] = Array.from({ length: 8 }, (_, i) => ({
				id: `node-${i}`,
				name: `Step ${i}`,
				type: 'n8n-nodes-base.set',
				typeVersion: 1,
				position: [i * 200, 0],
				parameters: {},
			}));

			test('a saved canvas over the ceiling with no groups gets a warning', async () => {
				mockParseAndValidate.mockResolvedValue({
					workflow: { ...mockWorkflowJson, nodes: wideNodes },
					warnings: [],
				});

				const result = await callHandler({ code: 'const wf = ...' }, createTool());

				const response = parseResult(result);
				expect(response.warnings).toEqual([
					expect.objectContaining({ code: 'TOP_LEVEL_ITEMS_OVER_CEILING' }),
				]);
			});
		});
	});
});
