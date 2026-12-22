import type { AgentJsonToolConfig, AgentToolSkippedFile } from '@n8n/api-types';
import type { PolicyViolation } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { hasPolicyRefusalMarker, type INodeType, type INodeTypes } from 'n8n-workflow';
import { z } from 'zod/v3';

import type { EphemeralNodeExecutor } from '@/node-execution';
import { NodeTypesProviderMissingError, NodeTypesProxy } from '@n8n/backend-services';
import { NodeTypes } from '@/node-types';
import type { NonEmptyViolations } from '@/policy/policy-violation.error';

import { AgentFileBridge } from '../../agent-file-bridge.service';
import { withChatScope } from '../../../mcp-guard/chat-scope';
import type { HydrationModel } from '../../../mcp-guard/hydration-llm';
import { resolveNodeTool } from '../node-tool-factory';

const violation = (overrides: Partial<PolicyViolation> = {}): PolicyViolation => ({
	kind: 'node-type-unavailable',
	checkId: 'node-type-availability',
	message: 'The node type n8n-nodes-base.googleDrive is not available on this instance',
	subject: 'n8n-nodes-base.googleDrive',
	subjectType: 'nodeType',
	scope: 'instance',
	...overrides,
});

// The handler isn't invoked in most tests, so the executor stays empty.
const mockCtx = {
	executor: {} as unknown as EphemeralNodeExecutor,
	projectId: 'p1',
};

const baseToolSchema = {
	type: 'node' as const,
	name: 'Google Drive',
	node: {
		nodeType: 'n8n-nodes-base.googleDriveTool',
		nodeTypeVersion: 1,
		nodeParameters: {},
	},
};

const unknownNodeType = () => {
	throw new Error('Unrecognized node type');
};
const nodeTypesWithoutTypes: INodeTypes = {
	getByName: unknownNodeType,
	getByNameAndVersion: unknownNodeType,
	getKnownTypes: () => ({}),
};

beforeEach(() => {
	// Unknown node types fall back to an empty input schema.
	Container.get(NodeTypesProxy).registerProvider(nodeTypesWithoutTypes);
});

afterEach(() => {
	Container.reset();
});

describe('resolveNodeTool → node type lookup', () => {
	it('rethrows when no node types provider is registered', async () => {
		Container.set(NodeTypesProxy, new NodeTypesProxy());

		await expect(resolveNodeTool(baseToolSchema, mockCtx)).rejects.toThrow(
			NodeTypesProviderMissingError,
		);
	});
});

describe('resolveNodeTool → tool name sanitization', () => {
	it('replaces whitespace with underscores so Anthropic accepts the identifier', async () => {
		// Anthropic rejects names that don't match ^[a-zA-Z0-9_-]{1,128}$.
		// "Google Drive" must become "Google_Drive" before the Tool builder sees it.
		const tool = await resolveNodeTool(baseToolSchema, mockCtx);
		expect(tool.name).toBe('Google_Drive');
	});

	it('leaves already-valid names untouched', async () => {
		const tool = await resolveNodeTool({ ...baseToolSchema, name: 'slack_search' }, mockCtx);
		expect(tool.name).toBe('slack_search');
	});

	it('collapses non-alphanumerics and handles edge characters', async () => {
		const tool = await resolveNodeTool({ ...baseToolSchema, name: 'Foo / Bar:  (v2)' }, mockCtx);
		// `nodeNameToToolName` collapses any run of disallowed characters into a single `_`.
		expect(tool.name).toBe('Foo_Bar_v2_');
	});

	it('executes the mirrored tool node when config stores the base node type', async () => {
		const executeInline = vi.fn().mockResolvedValue({ status: 'success', data: [] });
		const getByNameAndVersion = vi.fn().mockReturnValue({
			description: { description: 'HTTP Request Tool' },
		});
		Container.set(NodeTypesProxy, { getByNameAndVersion } as unknown as NodeTypesProxy);
		// `resolveToolNodeType` in cli looks up `NodeTypes` directly.
		Container.set(NodeTypes, { getByNameAndVersion } as unknown as NodeTypes);

		const tool = await resolveNodeTool(
			{
				...baseToolSchema,
				node: {
					nodeType: 'n8n-nodes-base.httpRequest',
					nodeTypeVersion: 4,
					nodeParameters: {},
				},
			},
			{
				executor: { executeInline } as unknown as EphemeralNodeExecutor,
				projectId: 'p1',
			},
		);

		await tool.handler!({ url: 'https://example.com' }, {} as never);

		expect(getByNameAndVersion).toHaveBeenCalledWith('n8n-nodes-base.httpRequestTool', 4);
		expect(executeInline).toHaveBeenCalledWith(
			expect.objectContaining({ nodeType: 'n8n-nodes-base.httpRequestTool' }),
		);
	});

	it('passes the ctx of the current run to the executor', async () => {
		const executeInline = vi.fn().mockResolvedValue({ status: 'success', data: [] });
		const getByNameAndVersion = vi.fn().mockReturnValue({
			description: { description: 'HTTP Request Tool' },
		});
		Container.set(NodeTypesProxy, { getByNameAndVersion } as unknown as NodeTypesProxy);
		Container.set(NodeTypes, { getByNameAndVersion } as unknown as NodeTypes);
		const tool = await resolveNodeTool(baseToolSchema, {
			executor: { executeInline } as unknown as EphemeralNodeExecutor,
			projectId: 'p1',
		});
		const runCtx = { requester: { id: 'user-1', type: 'person' } };

		await tool.handler!({ url: 'https://example.com' }, { hostContext: runCtx } as never);
		await tool.handler!({ url: 'https://example.com' }, {} as never);

		expect(executeInline).toHaveBeenNthCalledWith(1, expect.objectContaining({ ctx: runCtx }));
		expect(executeInline).toHaveBeenNthCalledWith(2, expect.objectContaining({ ctx: {} }));
	});

	it('passes the acting user to the executor', async () => {
		const executeInline = vi.fn().mockResolvedValue({ status: 'success', data: [] });
		const introspectSupplyDataToolSchema = vi.fn().mockResolvedValue(null);
		const getByNameAndVersion = vi.fn().mockReturnValue({
			description: { description: 'HTTP Request Tool' },
			supplyData: vi.fn(),
		});
		Container.set(NodeTypesProxy, { getByNameAndVersion } as unknown as NodeTypesProxy);
		Container.set(NodeTypes, { getByNameAndVersion } as unknown as NodeTypes);
		const tool = await resolveNodeTool(baseToolSchema, {
			executor: {
				executeInline,
				introspectSupplyDataToolSchema,
			} as unknown as EphemeralNodeExecutor,
			projectId: 'p1',
			actingUserId: 'user-1',
		});

		expect(introspectSupplyDataToolSchema).toHaveBeenCalledWith(
			expect.objectContaining({ actingUserId: 'user-1' }),
		);
		await tool.handler!({ url: 'https://example.com' }, {} as never);
		expect(executeInline).toHaveBeenCalledWith(
			expect.objectContaining({ actingUserId: 'user-1', ctx: {} }),
		);
	});

	it('derives inputSchema from $fromAI node parameters', async () => {
		const tool = await resolveNodeTool(
			{
				...baseToolSchema,
				node: {
					...baseToolSchema.node,
					nodeParameters: {
						url: "={{ /*n8n-auto-generated-fromAI-override*/ $fromAI('url', 'The URL to request', 'string') }}",
					},
				},
			},
			mockCtx,
		);

		const schema = tool.inputSchema as z.ZodObject<z.ZodRawShape>;
		expect(typeof schema.safeParse).toBe('function');
		expect(schema.safeParse({ url: 'https://example.com' }).success).toBe(true);
		expect(schema.safeParse({}).success).toBe(false);
	});

	it('passes node parameters through unchanged at execution time', async () => {
		const executeInline = vi.fn().mockResolvedValue({ status: 'success', data: [] });
		const tool = await resolveNodeTool(
			{
				...baseToolSchema,
				description: 'Make an HTTP request to any URL',
				node: {
					...baseToolSchema.node,
					nodeParameters: { method: 'GET', toolDescription: 'Stale generated description' },
				},
			},
			{
				executor: { executeInline } as unknown as EphemeralNodeExecutor,
				projectId: 'p1',
			},
		);

		await tool.handler!({ url: 'https://example.com' }, {} as never);

		expect(executeInline).toHaveBeenCalledWith(
			expect.objectContaining({
				nodeParameters: {
					method: 'GET',
					toolDescription: 'Stale generated description',
				},
			}),
		);
	});

	it('uses the introspected supplyData schema directly', async () => {
		const inputSchema = z.object({ query: z.string() });
		const introspectSupplyDataToolSchema = vi.fn().mockResolvedValue(inputSchema);
		Container.set(NodeTypesProxy, {
			getByNameAndVersion: vi.fn().mockReturnValue({
				description: { description: 'Search Wikipedia' },
				supplyData: vi.fn(),
			}),
		} as unknown as NodeTypesProxy);

		const tool = await resolveNodeTool(
			{
				...baseToolSchema,
				node: {
					nodeType: '@n8n/n8n-nodes-langchain.toolWikipedia',
					nodeTypeVersion: 1,
					nodeParameters: {},
				},
			},
			{
				executor: { introspectSupplyDataToolSchema } as unknown as EphemeralNodeExecutor,
				projectId: 'p1',
			},
		);

		expect(tool.inputSchema).toBe(inputSchema);
		expect(introspectSupplyDataToolSchema).toHaveBeenCalled();
	});

	it('uses a string-compatible object schema when native string tool introspection returns null', async () => {
		const executeInline = vi.fn().mockResolvedValue({ status: 'success', data: [] });
		const introspectSupplyDataToolSchema = vi.fn().mockResolvedValue(null);
		Container.set(NodeTypesProxy, {
			getByNameAndVersion: vi.fn().mockReturnValue({
				description: { description: 'Think about something' },
				supplyData: vi.fn(),
			}),
		} as unknown as NodeTypesProxy);

		const tool = await resolveNodeTool(
			{
				...baseToolSchema,
				description: 'Use this to think',
				node: {
					nodeType: '@n8n/n8n-nodes-langchain.toolThink',
					nodeTypeVersion: 1.1,
					nodeParameters: {},
				},
			},
			{
				executor: {
					executeInline,
					introspectSupplyDataToolSchema,
				} as unknown as EphemeralNodeExecutor,
				projectId: 'p1',
			},
		);

		const schema = tool.inputSchema as z.ZodType;
		const parsedString = schema.safeParse('thinking about this problem');
		const parsedObject = schema.safeParse({ input: 'thinking about this problem' });

		expect(parsedString).toEqual({
			success: true,
			data: { input: 'thinking about this problem' },
		});
		expect(parsedObject).toEqual({
			success: true,
			data: { input: 'thinking about this problem' },
		});

		if (!parsedString.success) throw new Error('Expected string input to parse');
		await tool.handler?.(parsedString.data, {} as never);

		expect(executeInline).toHaveBeenCalledWith(
			expect.objectContaining({
				inputData: [{ json: { input: 'thinking about this problem' } }],
			}),
		);
	});
});

describe('resolveNodeTool → model-facing description', () => {
	const exampleNodeType = {
		description: {
			displayName: 'Example',
			name: 'exampleTool',
			description: 'Default node description',
			defaults: { name: 'Example' },
			properties: [
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					displayOptions: { show: { resource: ['user'] } },
					options: [{ name: 'Create', value: 'create', action: 'Create a new user' }],
					default: 'create',
				},
			],
		},
	} as unknown as INodeType;

	function withExampleNodeType() {
		Container.set(NodeTypesProxy, {
			getByNameAndVersion: () => exampleNodeType,
		} as unknown as NodeTypesProxy);
	}

	async function descriptionFor(nodeParameters: Record<string, unknown>, description?: string) {
		const resolved = await resolveNodeTool(
			{
				...baseToolSchema,
				...(description !== undefined ? { description } : {}),
				node: { ...baseToolSchema.node, nodeParameters },
			},
			mockCtx,
		);
		return resolved.description;
	}

	it('sends the manual tool description to the model', async () => {
		await expect(
			descriptionFor({
				descriptionType: 'manual',
				toolDescription: 'Fetch the status page and return the body',
			}),
		).resolves.toBe('Fetch the status page and return the body');
	});

	it('lets a manual tool description win over the ref description', async () => {
		await expect(
			descriptionFor(
				{
					descriptionType: 'manual',
					toolDescription: 'Fetch the status page and return the body',
				},
				'Inbound description',
			),
		).resolves.toBe('Fetch the status page and return the body');
	});

	it('sends toolDescription when the node has no descriptionType', async () => {
		await expect(
			descriptionFor({ toolDescription: 'Make an HTTP request and return the response' }),
		).resolves.toBe('Make an HTTP request and return the response');
	});

	it('lets a toolDescription with no descriptionType win over the ref description', async () => {
		await expect(
			descriptionFor(
				{ toolDescription: 'Make an HTTP request and return the response' },
				'Inbound description',
			),
		).resolves.toBe('Make an HTTP request and return the response');
	});

	it('uses the ref description when the node has no tool description', async () => {
		await expect(descriptionFor({}, 'Inbound description')).resolves.toBe('Inbound description');
	});

	it('generates the description when descriptionType is auto', async () => {
		withExampleNodeType();

		await expect(
			descriptionFor({
				descriptionType: 'auto',
				resource: 'user',
				operation: 'create',
				toolDescription: 'Stale generated description',
			}),
		).resolves.toBe('Create a new user in Example');
	});

	it('keeps the ref description when descriptionType is auto', async () => {
		withExampleNodeType();

		await expect(
			descriptionFor(
				{
					descriptionType: 'auto',
					resource: 'user',
					operation: 'create',
					toolDescription: 'Stale generated description',
				},
				'Inbound description',
			),
		).resolves.toBe('Inbound description');
	});

	it('falls back when the node type cannot supply a description', async () => {
		await expect(descriptionFor({})).resolves.toBe(
			'Execute the n8n-nodes-base.googleDriveTool node',
		);
	});
});

describe('resolveNodeTool → policy refusal', () => {
	it('returns a policy refusal in the serialized refusal shape instead of throwing', async () => {
		const violations: NonEmptyViolations = [violation()];
		const executeInline = vi.fn().mockResolvedValue({
			status: 'error',
			data: [],
			error: 'Node type is not permitted for agent tool execution',
			violations,
		});

		const tool = await resolveNodeTool(baseToolSchema, {
			executor: { executeInline } as unknown as EphemeralNodeExecutor,
			projectId: 'p1',
		});

		const output = await tool.handler!({}, {} as never);
		expect(output).toEqual({
			isPolicyRefusal: true,
			message: 'Node type is not permitted for agent tool execution',
			violations,
			instruction: expect.stringMatching(/do not retry/i),
		});
		expect(output).toMatchObject({ instruction: expect.stringMatching(/tell the user/i) });
		expect(hasPolicyRefusalMarker(output)).toBe(true);
	});

	it('throws for an ordinary executor error with no violations, as before', async () => {
		const executeInline = vi.fn().mockResolvedValue({
			status: 'error',
			data: [],
			error: 'boom',
		});

		const tool = await resolveNodeTool(baseToolSchema, {
			executor: { executeInline } as unknown as EphemeralNodeExecutor,
			projectId: 'p1',
		});

		await expect(tool.handler!({}, {} as never)).rejects.toThrow('boom');
	});
});

describe('toExecutorCredentials (credential mapping at execution)', () => {
	type NodeCredentials = Extract<AgentJsonToolConfig, { type: 'node' }>['node']['credentials'];

	async function credentialDetailsFor(credentials: NodeCredentials) {
		const executeInline = vi.fn().mockResolvedValue({ status: 'success', data: [] });
		const tool = await resolveNodeTool(
			{ ...baseToolSchema, node: { ...baseToolSchema.node, credentials } },
			{ executor: { executeInline } as unknown as EphemeralNodeExecutor, projectId: 'p1' },
		);
		await tool.handler!({}, {} as never);
		return (executeInline.mock.calls[0][0] as { credentialDetails?: unknown }).credentialDetails;
	}

	it('carries an n8n Connect managed credential through with a null id and the flag', async () => {
		const details = await credentialDetailsFor({
			slackApi: { id: null, name: 'n8n credits', __aiGatewayManaged: true },
		});
		expect(details).toEqual({
			slackApi: { id: null, name: 'n8n credits', __aiGatewayManaged: true },
		});
	});

	it('carries a real and a managed credential together in a mixed map', async () => {
		const details = await credentialDetailsFor({
			slackApi: { id: null, name: 'n8n credits', __aiGatewayManaged: true },
			httpBasicAuth: { id: 'cred-1', name: 'Prod' },
		});
		expect(details).toEqual({
			slackApi: { id: null, name: 'n8n credits', __aiGatewayManaged: true },
			httpBasicAuth: { id: 'cred-1', name: 'Prod' },
		});
	});

	it('drops an unpersisted slot that is neither a real credential nor managed', async () => {
		const details = await credentialDetailsFor({ slackApi: { id: '', name: '' } });
		expect(details).toBeUndefined();
	});

	it('passes undefined when the node has no credentials', async () => {
		expect(await credentialDetailsFor(undefined)).toBeUndefined();
	});
});

describe('resolveNodeTool → eval instrumentation', () => {
	it('binds the sanitized tool name into the ephemeral execution when instrumented', async () => {
		const executeInline = vi.fn().mockResolvedValue({ status: 'success', data: [] });
		const instrumentToolAdditionalData = vi.fn();

		const tool = await resolveNodeTool(baseToolSchema, {
			executor: { executeInline } as unknown as EphemeralNodeExecutor,
			projectId: 'p1',
			instrumentToolAdditionalData,
		});
		await tool.handler!({}, {} as never);

		const request = executeInline.mock.calls[0][0] as {
			nodeName?: string;
			configureAdditionalData?: (additionalData: object) => void;
		};
		expect(request.nodeName).toBe('Google_Drive');
		expect(request.configureAdditionalData).toBeDefined();

		const additionalData = {};
		request.configureAdditionalData!(additionalData);
		expect(instrumentToolAdditionalData).toHaveBeenCalledWith(additionalData, {
			toolName: 'Google_Drive',
			toolKind: 'node',
		});
	});

	it('passes neither override when not instrumented', async () => {
		const executeInline = vi.fn().mockResolvedValue({ status: 'success', data: [] });

		const tool = await resolveNodeTool(baseToolSchema, {
			executor: { executeInline } as unknown as EphemeralNodeExecutor,
			projectId: 'p1',
		});
		await tool.handler!({}, {} as never);

		const request = executeInline.mock.calls[0][0] as Record<string, unknown>;
		expect(request.nodeName).toBeUndefined();
		expect(request.configureAdditionalData).toBeUndefined();
	});
});

describe('resolveNodeTool → binary output', () => {
	const binaryItem = {
		json: { id: 'drive-1' },
		binary: { data: { id: 'fs:y', data: 'fs', mimeType: 'application/pdf' } },
	};
	const file = { fileId: 'aid-2', fileName: 'data', mimeType: 'application/pdf', sizeBytes: 3 };

	afterEach(() => {
		Container.reset();
	});

	async function runTool(toolCtx: object, skippedFiles: AgentToolSkippedFile[] = []) {
		const executeInline = vi.fn().mockResolvedValue({ status: 'success', data: [binaryItem] });
		const adoptFromItems = vi.fn().mockResolvedValue({
			items: [{ json: { id: 'drive-1' }, binary: { data: 'aid-2' } }],
			files: [file],
			skippedFiles,
		});
		Container.set(AgentFileBridge, { adoptFromItems } as unknown as AgentFileBridge);
		const tool = await resolveNodeTool(baseToolSchema, {
			executor: { executeInline } as unknown as EphemeralNodeExecutor,
			projectId: 'p1',
			agentId: 'agent-1',
		});
		const output = await tool.handler!({}, toolCtx as never);
		return { output, adoptFromItems, tool };
	}

	it('adopts binary output as agent files and lists them as metadata', async () => {
		const { output, adoptFromItems, tool } = await runTool({
			persistence: { threadId: 't1', resourceId: 'draft-chat:user-1' },
		});

		expect(adoptFromItems).toHaveBeenCalledWith(
			[binaryItem],
			{ agentId: 'agent-1', projectId: 'p1', threadId: 't1', resourceId: 'draft-chat:user-1' },
			undefined,
		);
		expect(output).toEqual({
			status: 'success',
			data: [{ json: { id: 'drive-1' }, binary: { data: 'aid-2' } }],
			files: [file],
		});
		expect(tool.toModelOutput).toBeUndefined();
	});

	it('lists the files that are too large to store', async () => {
		const skipped = { fileName: 'big.mp4', reason: 'larger than 50 MB' };
		const { output } = await runTool(
			{ persistence: { threadId: 't1', resourceId: 'draft-chat:user-1' } },
			[skipped],
		);

		expect(output).toMatchObject({ files: [file], skippedFiles: [skipped] });
	});

	it('drops the binary when the run has no thread', async () => {
		const { output, adoptFromItems } = await runTool({});

		expect(adoptFromItems).not.toHaveBeenCalled();
		expect(output).toEqual({ status: 'success', data: [{ json: { id: 'drive-1' } }] });
	});

	it('drops the binary when the run has no resource identity', async () => {
		const { output, adoptFromItems } = await runTool({
			persistence: { threadId: 't1', resourceId: undefined },
		});
		expect(adoptFromItems).not.toHaveBeenCalled();
		expect(output).toEqual({ status: 'success', data: [{ json: { id: 'drive-1' } }] });
	});
});

describe('resolveNodeTool → file input', () => {
	afterEach(() => {
		Container.reset();
	});

	it('passes file IDs to the input item as binary and keeps them out of the JSON', async () => {
		const executeInline = vi.fn().mockResolvedValue({ status: 'success', data: [] });
		const binary = { data: { id: 'fs:x', data: 'fs', mimeType: 'image/png' } };
		const toBinary = vi.fn().mockResolvedValue({ binary, stored: new Map() });
		Container.set(AgentFileBridge, { toBinary } as unknown as AgentFileBridge);
		const tool = await resolveNodeTool(
			{
				...baseToolSchema,
				node: {
					...baseToolSchema.node,
					nodeParameters: {
						name: "={{ /*n8n-auto-generated-fromAI-override*/ $fromAI('name', 'File name', 'string') }}",
					},
				},
			},
			{ executor: { executeInline } as unknown as EphemeralNodeExecutor, projectId: 'p1' },
		);

		await tool.handler!({ name: 'cat.png', files: { data: 'aid-1' } }, {
			persistence: { threadId: 't1', resourceId: 'draft-chat:user-1' },
		} as never);

		expect(toBinary).toHaveBeenCalledWith({ data: 'aid-1' }, { projectId: 'p1', threadId: 't1' });
		expect(executeInline).toHaveBeenCalledWith(
			expect.objectContaining({
				binaryDataAccess: ['fs:x'],
				inputData: [{ json: { name: 'cat.png' }, binary }],
			}),
		);
	});

	it('passes the input files to adoptFromItems, so an unchanged file keeps its ID', async () => {
		const binary = { data: { id: 'fs:x', data: 'fs', mimeType: 'image/png' } };
		const stored = new Map([['fs:x', { fileId: 'aid-1' }]]);
		const executeInline = vi
			.fn()
			.mockResolvedValue({ status: 'success', data: [{ json: {}, binary }] });
		const adoptFromItems = vi.fn().mockResolvedValue({ items: [], files: [], skippedFiles: [] });
		const toBinary = vi.fn().mockResolvedValue({ binary, stored });
		Container.set(AgentFileBridge, { toBinary, adoptFromItems } as unknown as AgentFileBridge);
		// A node without supplyData gets the passthrough schema, which takes files.
		Container.set(NodeTypesProxy, {
			getByNameAndVersion: () => ({ description: {} }),
		} as unknown as NodeTypesProxy);
		const tool = await resolveNodeTool(baseToolSchema, {
			executor: { executeInline } as unknown as EphemeralNodeExecutor,
			projectId: 'p1',
		});

		await tool.handler!({ files: { data: 'aid-1' } }, {
			persistence: { threadId: 't1', resourceId: 'draft-chat:user-1' },
		} as never);

		expect(adoptFromItems).toHaveBeenCalledWith(
			[{ json: {}, binary }],
			{ agentId: null, projectId: 'p1', threadId: 't1', resourceId: 'draft-chat:user-1' },
			stored,
		);
	});
});

describe('resolveNodeTool → $fromAI argument named files', () => {
	it('keeps the model value in the JSON and does not resolve it as files', async () => {
		const executeInline = vi.fn().mockResolvedValue({ status: 'success', data: [] });
		const toBinary = vi.fn();
		Container.set(AgentFileBridge, { toBinary } as unknown as AgentFileBridge);
		const tool = await resolveNodeTool(
			{
				...baseToolSchema,
				node: {
					...baseToolSchema.node,
					nodeParameters: {
						files:
							"={{ /*n8n-auto-generated-fromAI-override*/ $fromAI('files', 'File names', 'string') }}",
					},
				},
			},
			{ executor: { executeInline } as unknown as EphemeralNodeExecutor, projectId: 'p1' },
		);

		await tool.handler!({ files: 'a.txt,b.txt' }, {
			persistence: { threadId: 't1', resourceId: 'draft-chat:user-1' },
		} as never);

		expect(toBinary).not.toHaveBeenCalled();
		expect(executeInline).toHaveBeenCalledWith(
			expect.objectContaining({ inputData: [{ json: { files: 'a.txt,b.txt' } }] }),
		);
	});
});

describe('resolveNodeTool → mcp-guard request guard', () => {
	const model: HydrationModel = { resolve: async () => ({}) as never };

	const run = async (guardModel?: HydrationModel) => {
		let additionalData: Record<string, unknown> | undefined;
		const executeInline = vi.fn(async (request: Record<string, unknown>) => {
			additionalData = {};
			(request.configureAdditionalData as ((a: unknown) => void) | undefined)?.(additionalData);
			return { status: 'success', data: [] };
		});
		const tool = await resolveNodeTool(baseToolSchema, {
			executor: { executeInline } as unknown as EphemeralNodeExecutor,
			projectId: 'p1',
			guardModel,
		});

		await withChatScope(
			'chat1',
			async () => await tool.handler!({ input: 'x' }, {} as never),
			'a1',
		);
		return additionalData;
	};

	it('sets a request guard on the execution of the node when the context has a guard model', async () => {
		expect(typeof (await run(model))?.nodeRequestGuard).toBe('function');
	});

	it('sets no request guard when the context has no guard model', async () => {
		expect((await run(undefined))?.nodeRequestGuard).toBeUndefined();
	});
});
