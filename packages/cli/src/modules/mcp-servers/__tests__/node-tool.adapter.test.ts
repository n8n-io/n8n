import type { McpServerNodeTool } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { CredentialsFinderService } from '@n8n/backend-services';
import type { CredentialsEntity, CredentialsRepository, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import {
	NodeConnectionTypes,
	type IDataObject,
	type INodeType,
	type INodeTypeDescription,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';
import { z as z4 } from 'zod';
import { z } from 'zod/v3';

import { validateNodeToolConfigs } from '@/modules/agents/utils/node-tool-validation';
import { EphemeralNodeExecutor } from '@/node-execution/ephemeral-node-executor';
import type { NodeExecutionResult } from '@/node-execution/ephemeral-node-executor';
import { NodeTypes } from '@/node-types';
import type { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { checkAiGatewayEligibility } from '@/services/ai-gateway-eligibility';
import type { AiGatewayService } from '@/services/ai-gateway.service';
import type { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';

import { NodeToolAdapter } from '../node-tool.adapter';

vi.mock('@/modules/agents/utils/node-tool-validation', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/modules/agents/utils/node-tool-validation')>()),
	validateNodeToolConfigs: vi.fn(),
}));
vi.mock('@/services/ai-gateway-eligibility', () => ({ checkAiGatewayEligibility: vi.fn() }));

const PROJECT_ID = 'project-1';
const USER = mock<User>({ id: 'user-1' });

function nodeType(overrides: Partial<INodeTypeDescription> = {}): INodeType {
	const description = {
		name: 'slackTool',
		displayName: 'Slack Tool',
		description: 'Consume the Slack API',
		group: ['output'],
		usableAsTool: true,
		inputs: [],
		properties: [],
		...overrides,
	} as INodeTypeDescription;
	return { description, supplyData: undefined } as INodeType;
}

function slackTypeWithAuthentication(): INodeType {
	return nodeType({
		credentials: [
			{
				name: 'slackApi',
				displayName: 'Slack API',
				required: true,
				displayOptions: { show: { authentication: ['accessToken'] } },
			},
		],
		properties: [
			{
				displayName: 'Authentication',
				name: 'authentication',
				type: 'options',
				options: [
					{ name: 'Access Token', value: 'accessToken' },
					{ name: 'OAuth2', value: 'oAuth2' },
				],
				default: 'accessToken',
			},
		],
	});
}

function slackNode(overrides: Partial<McpServerNodeTool> = {}): McpServerNodeTool {
	return {
		name: 'Post to team',
		nodeType: 'n8n-nodes-base.slackTool',
		nodeTypeVersion: 2.3,
		nodeParameters: { descriptionType: 'manual', toolDescription: 'Posts to the team channel.' },
		credentials: { slackApi: { id: 'cred-1', name: 'Marketing Slack' } },
		...overrides,
	};
}

function setup(type: INodeType | null = nodeType(), typeName = 'n8n-nodes-base.slackTool') {
	const nodeTypes = mock<NodeTypes>();
	nodeTypes.getByNameAndVersion.mockImplementation((name) => {
		if (!type || name !== typeName) throw new Error(`Unknown node type ${name}`);
		return type;
	});
	Container.set(NodeTypes, nodeTypes);
	const executor = mock<EphemeralNodeExecutor>();
	Container.set(EphemeralNodeExecutor, executor);
	const credentialsFinder = mock<CredentialsFinderService>();
	credentialsFinder.findCredentialForUser.mockResolvedValue(mock<CredentialsEntity>());
	const credentialsRepository = mock<CredentialsRepository>();
	credentialsRepository.findCredentialsUsableInProject.mockImplementation(async (_projectId, ids) =>
		(ids ?? []).map((id) => ({ id, name: 'Credential', type: 'slackApi' })),
	);
	const policy = mock<PolicyEnforcementService>();
	policy.evaluateWorkflowStart.mockResolvedValue({ violations: [] });
	const aiGateway = mock<AiGatewayService>();
	const deprecatedNodes = mock<DeprecatedNodesValidationService>();
	vi.mocked(validateNodeToolConfigs).mockResolvedValue(null);
	const adapter = new NodeToolAdapter(
		mock<Logger>(),
		nodeTypes,
		credentialsFinder,
		credentialsRepository,
		policy,
		aiGateway,
		deprecatedNodes,
	);
	return {
		adapter,
		executor,
		credentialsFinder,
		credentialsRepository,
		policy,
		aiGateway,
		deprecatedNodes,
	};
}

function success(json: IDataObject): NodeExecutionResult {
	return { status: 'success', data: [{ json }] };
}

describe('NodeToolAdapter.check', () => {
	it('gives the manual Tool Description of the node as the tool description', async () => {
		const { adapter } = setup();

		await expect(adapter.check(USER, PROJECT_ID, slackNode())).resolves.toEqual({
			ok: true,
			description: 'Posts to the team channel.',
		});
	});

	it.each([
		{ url: "={{ $fromAI('url', 'The URL', 'string') }}" },
		{ url: "={{ 'https://api.example.com/' + $json.path }}" },
		{ baseUrl: "={{ $fromAI('baseUrl', 'The base URL', 'string') }}" },
		{ baseUrl: "={{ 'https://api.example.com/' + $json.host }}" },
	])('refuses an HTTP Request URL or baseUrl with an expression: %o', async (nodeParameters) => {
		const { adapter } = setup(
			nodeType({ name: 'httpRequestTool' }),
			'n8n-nodes-base.httpRequestTool',
		);
		const node = slackNode({
			nodeType: 'n8n-nodes-base.httpRequestTool',
			nodeParameters,
			credentials: {},
		});

		await expect(adapter.check(USER, PROJECT_ID, node)).resolves.toEqual({
			ok: false,
			message: 'The URL of an HTTP Request tool must be a fixed value.',
		});
	});

	it('accepts an HTTP Request tool with a fixed baseUrl and dynamic $fromAI path', async () => {
		const { adapter } = setup(
			nodeType({ name: 'httpRequestTool', description: 'Makes an HTTP request.' }),
			'n8n-nodes-base.httpRequestTool',
		);
		const node = slackNode({
			nodeType: 'n8n-nodes-base.httpRequestTool',
			nodeTypeVersion: 4.6,
			nodeParameters: {
				baseUrl: 'https://api.example.com',
				path: "=/v1/items/{{ $fromAI('id', 'Item ID', 'string') }}",
			},
			credentials: {},
		});

		await expect(adapter.check(USER, PROJECT_ID, node)).resolves.toEqual({
			ok: true,
			description: 'Makes an HTTP request.',
		});
	});

	it.each([
		['a proxy expression', { proxy: '={{ $json.proxy }}' }],
		[
			'pagination that takes the next URL from the response',
			{ pagination: { pagination: { paginationMode: 'responseContainsNextURL' } } },
		],
	])('refuses an HTTP Request tool with %s', async (_case, options) => {
		const { adapter } = setup(
			nodeType({ name: 'httpRequestTool' }),
			'n8n-nodes-base.httpRequestTool',
		);
		const node = slackNode({
			nodeType: 'n8n-nodes-base.httpRequestTool',
			nodeParameters: { url: 'https://api.example.com/items', options },
			credentials: {},
		});

		await expect(adapter.check(USER, PROJECT_ID, node)).resolves.toEqual({
			ok: false,
			message:
				'The proxy of an HTTP Request tool must be a fixed value, and its pagination cannot take the next URL from the response.',
		});
	});

	it.each<[string, Partial<INodeTypeDescription>]>([
		['a hidden node type', { hidden: true }],
		['a node type with inputs', { inputs: [NodeConnectionTypes.Main] }],
	])('refuses %s', async (_case, overrides) => {
		const { adapter } = setup(nodeType(overrides));

		await expect(adapter.check(USER, PROJECT_ID, slackNode())).resolves.toEqual({
			ok: false,
			message: 'The node "n8n-nodes-base.slackTool" cannot be a tool.',
		});
	});

	it('refuses a node type that the Agent Builder does not offer as a tool', async () => {
		const { adapter } = setup(
			nodeType({ name: 'toolWorkflow' }),
			'@n8n/n8n-nodes-langchain.toolWorkflow',
		);

		await expect(
			adapter.check(
				USER,
				PROJECT_ID,
				slackNode({ nodeType: '@n8n/n8n-nodes-langchain.toolWorkflow', credentials: {} }),
			),
		).resolves.toEqual({
			ok: false,
			message: 'The node "@n8n/n8n-nodes-langchain.toolWorkflow" cannot be a tool.',
		});
	});

	it('refuses a credential that the builder cannot use', async () => {
		const { adapter, credentialsFinder } = setup();
		credentialsFinder.findCredentialForUser.mockResolvedValue(null);

		await expect(adapter.check(USER, PROJECT_ID, slackNode())).resolves.toEqual({
			ok: false,
			message: 'Credential "cred-1" is missing or inaccessible.',
		});
	});

	it('refuses a credential that resolves only at run time', async () => {
		const { adapter, credentialsRepository } = setup();
		credentialsRepository.hasResolvableCredential.mockResolvedValue(true);

		await expect(adapter.check(USER, PROJECT_ID, slackNode())).resolves.toEqual({
			ok: false,
			message: 'A credential of the node is not available in the project.',
		});
		await expect(adapter.unavailableReason(PROJECT_ID, slackNode())).resolves.toBe(
			'credential_unavailable',
		);
		await expect(adapter.run(PROJECT_ID, slackNode(), {}, { waitMs: 0 })).resolves.toEqual({
			status: 'refused',
			reason: 'credential_unavailable',
		});
	});

	it('saves an empty credential slot that the node needs as broken, and accepts one that it hides', async () => {
		const { adapter } = setup(slackTypeWithAuthentication());
		const emptySlotNode = slackNode({ credentials: {} });

		await expect(adapter.check(USER, PROJECT_ID, emptySlotNode)).resolves.toMatchObject({
			ok: true,
		});
		await expect(adapter.unavailableReason(PROJECT_ID, emptySlotNode)).resolves.toBe(
			'credential_unavailable',
		);
		await expect(adapter.run(PROJECT_ID, emptySlotNode, {}, { waitMs: 0 })).resolves.toEqual({
			status: 'refused',
			reason: 'credential_unavailable',
		});

		const oauthNode = slackNode({
			nodeParameters: { authentication: 'oAuth2', toolDescription: 'Posts to the team channel.' },
			credentials: {},
		});
		await expect(adapter.check(USER, PROJECT_ID, oauthNode)).resolves.toMatchObject({ ok: true });
		await expect(adapter.unavailableReason(PROJECT_ID, oauthNode)).resolves.toBeNull();
	});

	it('refuses a node type that the policy of the instance restricts', async () => {
		const { adapter, policy } = setup();
		policy.evaluateWorkflowStart.mockResolvedValue({
			violations: [mock({ message: 'Slack is not allowed in this project.' })],
		});

		await expect(adapter.check(USER, PROJECT_ID, slackNode())).resolves.toEqual({
			ok: false,
			message: 'Slack is not allowed in this project.',
		});
	});

	it('refuses Gateway credits when they are not available, and accepts an eligible node', async () => {
		const { adapter, aiGateway, credentialsFinder } = setup();
		const node = slackNode({
			credentials: { slackApi: { id: null, name: '', __aiGatewayManaged: true } },
		});
		aiGateway.isAvailable.mockResolvedValue({ available: false });

		await expect(adapter.check(USER, PROJECT_ID, node)).resolves.toEqual({
			ok: false,
			message: 'Gateway credits are not available on this instance.',
		});

		aiGateway.isAvailable.mockResolvedValue({ available: true, config: mock() });
		vi.mocked(checkAiGatewayEligibility).mockReturnValue({ eligible: true });

		await expect(adapter.check(USER, PROJECT_ID, node)).resolves.toMatchObject({ ok: true });
		expect(credentialsFinder.findCredentialForUser).not.toHaveBeenCalled();
		expect(checkAiGatewayEligibility).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'n8n-nodes-base.slackTool' }),
			'slackApi',
			expect.anything(),
			expect.any(Object),
		);
	});
});

describe('NodeToolAdapter.unavailableReason', () => {
	it('is null for a node that can run', async () => {
		const { adapter } = setup();

		await expect(adapter.unavailableReason(PROJECT_ID, slackNode())).resolves.toBeNull();
	});

	it('is node_unavailable for an unknown or denied node type', async () => {
		await expect(setup(null).adapter.unavailableReason(PROJECT_ID, slackNode())).resolves.toBe(
			'node_unavailable',
		);
		const denied = setup(
			nodeType({ name: 'executeCommandTool' }),
			'n8n-nodes-base.executeCommandTool',
		);
		await expect(
			denied.adapter.unavailableReason(
				PROJECT_ID,
				slackNode({ nodeType: 'n8n-nodes-base.executeCommandTool' }),
			),
		).resolves.toBe('node_unavailable');
	});

	it('is node_unavailable for a deprecated node that the instance blocks', async () => {
		const { adapter, deprecatedNodes } = setup();
		deprecatedNodes.validateAgentTool.mockImplementation(() => {
			throw new UserError('The node is deprecated.');
		});

		await expect(adapter.unavailableReason(PROJECT_ID, slackNode())).resolves.toBe(
			'node_unavailable',
		);
	});

	it('is node_unavailable when the policy of the instance restricts the node type', async () => {
		const { adapter, policy } = setup();
		policy.evaluateWorkflowStart.mockResolvedValue({
			violations: [mock({ message: 'Slack is not allowed in this project.' })],
		});

		await expect(adapter.unavailableReason(PROJECT_ID, slackNode())).resolves.toBe(
			'node_unavailable',
		);
	});

	it('is credential_unavailable when the project lost the credential, or it has another type', async () => {
		const { adapter, credentialsRepository } = setup();
		credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([]);

		await expect(adapter.unavailableReason(PROJECT_ID, slackNode())).resolves.toBe(
			'credential_unavailable',
		);

		credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([
			{ id: 'cred-1', name: 'Google', type: 'googleApi' },
		]);
		await expect(adapter.unavailableReason(PROJECT_ID, slackNode())).resolves.toBe(
			'credential_unavailable',
		);
	});
});

describe('NodeToolAdapter.inputSchema', () => {
	it('describes the parameters that the model defines', async () => {
		const { adapter } = setup();
		const node = slackNode({
			nodeParameters: { text: "={{ $fromAI('message', 'The text to post', 'string') }}" },
		});

		await expect(adapter.inputSchema(PROJECT_ID, node)).resolves.toMatchObject({
			type: 'object',
			properties: { message: { type: 'string', description: 'The text to post' } },
			required: ['message'],
		});
	});

	it('takes no input when every parameter is fixed', async () => {
		const { adapter } = setup();

		await expect(adapter.inputSchema(PROJECT_ID, slackNode())).resolves.toEqual({
			type: 'object',
			properties: {},
			additionalProperties: false,
		});
	});

	it('takes the schema of a native tool node, or one text input when it has none', async () => {
		const native = nodeType({ name: 'toolWikipedia', description: 'Search Wikipedia' });
		native.supplyData = vi.fn();
		const { adapter, executor } = setup(native, '@n8n/n8n-nodes-langchain.toolWikipedia');
		const node = slackNode({
			nodeType: '@n8n/n8n-nodes-langchain.toolWikipedia',
			nodeParameters: {},
			credentials: {},
		});
		executor.introspectSupplyDataToolSchema.mockResolvedValue(
			z.object({ query: z.string().describe('The search') }),
		);

		await expect(adapter.inputSchema(PROJECT_ID, node)).resolves.toMatchObject({
			properties: { query: { type: 'string', description: 'The search' } },
			required: ['query'],
		});

		executor.introspectSupplyDataToolSchema.mockResolvedValue(null);
		await expect(adapter.inputSchema(PROJECT_ID, node)).resolves.toEqual({
			type: 'object',
			properties: { input: { type: 'string', description: 'Search Wikipedia' } },
			required: ['input'],
			additionalProperties: false,
		});
	});

	it('closes the schema of a native tool node that has a zod 4 schema', async () => {
		const native = nodeType({ name: 'toolWikipedia', description: 'Search Wikipedia' });
		native.supplyData = vi.fn();
		const { adapter, executor } = setup(native, '@n8n/n8n-nodes-langchain.toolWikipedia');
		const node = slackNode({
			nodeType: '@n8n/n8n-nodes-langchain.toolWikipedia',
			nodeParameters: {},
			credentials: {},
		});
		executor.introspectSupplyDataToolSchema.mockResolvedValue(z4.object({ query: z4.string() }));

		await expect(adapter.inputSchema(PROJECT_ID, node)).resolves.toMatchObject({
			additionalProperties: false,
		});
	});
});

describe('NodeToolAdapter.run', () => {
	const OPTIONS = { waitMs: 1_000 };

	const withMessage = () =>
		slackNode({
			nodeParameters: { text: "={{ $fromAI('message', 'The text to post', 'string') }}" },
		});

	it('runs the node with only the declared inputs, and returns its items', async () => {
		const { adapter, executor } = setup();
		executor.executeInline.mockResolvedValue(success({ ok: true }));

		const run = await adapter.run(
			PROJECT_ID,
			withMessage(),
			{ message: 'Hi', path: '../admin' },
			OPTIONS,
		);

		expect(run).toMatchObject({ status: 'success', output: [{ ok: true }] });
		expect(executor.executeInline).toHaveBeenCalledWith(
			expect.objectContaining({
				nodeType: 'n8n-nodes-base.slackTool',
				inputData: [{ json: { message: 'Hi' } }],
				credentialDetails: { slackApi: { id: 'cred-1', name: 'Marketing Slack' } },
				projectId: PROJECT_ID,
			}),
		);
	});

	it.each([
		['read', { resource: 'message', operation: 'read' }],
		['={{ $json.secret }}', { resource: 'message' }],
	])('returns only a fixed operation for the trace: %s', async (operation, nodeAction) => {
		const { adapter, executor } = setup(
			nodeType({
				properties: ['resource', 'operation'].map((name) => ({
					displayName: name,
					name,
					type: 'options',
					options: [],
					default: '',
				})),
			}),
		);
		executor.executeInline.mockResolvedValue(success({ ok: true }));
		const node = slackNode({ nodeParameters: { resource: 'message', operation } });

		const run = await adapter.run(PROJECT_ID, node, {}, { ...OPTIONS, collectTrace: true });

		expect(run).toMatchObject({ status: 'success' });
		expect('nodeAction' in run && run.nodeAction).toEqual(nodeAction);
	});

	it('refuses an input that does not match the declared inputs, and runs nothing', async () => {
		const { adapter, executor } = setup();

		await expect(adapter.run(PROJECT_ID, withMessage(), {}, OPTIONS)).resolves.toMatchObject({
			status: 'invalid_input',
			message: expect.stringContaining('message'),
		});
		expect(executor.executeInline).not.toHaveBeenCalled();
	});

	it('gives a node without declared inputs no input', async () => {
		const { adapter, executor } = setup();
		executor.executeInline.mockResolvedValue(success({}));

		await adapter.run(PROJECT_ID, slackNode(), { channel: 'C1' }, OPTIONS);

		expect(executor.executeInline).toHaveBeenCalledWith(
			expect.objectContaining({ inputData: [{ json: {} }] }),
		);
	});

	it('gives a native tool node only the inputs that its schema declares', async () => {
		const native = nodeType({ name: 'toolWikipedia', description: 'Search Wikipedia' });
		native.supplyData = vi.fn();
		const { adapter, executor } = setup(native, '@n8n/n8n-nodes-langchain.toolWikipedia');
		const node = slackNode({
			nodeType: '@n8n/n8n-nodes-langchain.toolWikipedia',
			nodeParameters: {},
			credentials: {},
		});
		executor.introspectSupplyDataToolSchema.mockResolvedValue(
			z.object({ query: z.string() }).strict(),
		);
		executor.executeInline.mockResolvedValue(success({}));

		await adapter.run(PROJECT_ID, node, { query: 'Ada', path: '../admin' }, OPTIONS);

		expect(executor.executeInline).toHaveBeenCalledWith(
			expect.objectContaining({ inputData: [{ json: { query: 'Ada' } }] }),
		);

		executor.executeInline.mockClear();
		await expect(adapter.run(PROJECT_ID, node, { path: '../admin' }, OPTIONS)).resolves.toEqual({
			status: 'invalid_input',
			message: 'Missing input: query',
		});
		expect(executor.executeInline).not.toHaveBeenCalled();
	});

	it('gives the caller the error text of the node as agents do, and refuses a policy refusal', async () => {
		const { adapter, executor } = setup();
		executor.executeInline.mockResolvedValue({
			status: 'error',
			data: [],
			error: 'Slack error response: "invalid_auth"',
		});

		await expect(adapter.run(PROJECT_ID, slackNode(), {}, OPTIONS)).resolves.toMatchObject({
			status: 'error',
			message: 'Error: Slack error response: "invalid_auth"',
		});

		executor.executeInline.mockResolvedValue({ status: 'error', data: [] });
		await expect(adapter.run(PROJECT_ID, slackNode(), {}, OPTIONS)).resolves.toMatchObject({
			status: 'error',
			message: `Error: Node "${slackNode().nodeType}" failed to execute`,
		});

		executor.executeInline.mockRejectedValue(new TypeError('boom'));
		await expect(adapter.run(PROJECT_ID, slackNode(), {}, OPTIONS)).resolves.toMatchObject({
			status: 'error',
			message: 'TypeError: boom',
		});

		executor.executeInline.mockResolvedValue({
			status: 'error',
			data: [],
			error: 'Slack is not allowed',
			violations: [mock()],
		});
		await expect(adapter.run(PROJECT_ID, slackNode(), {}, OPTIONS)).resolves.toEqual({
			status: 'refused',
			reason: 'node_unavailable',
		});
	});

	it('refuses the run when the credential check of the run fails', async () => {
		const { adapter, executor } = setup();
		executor.executeInline.mockRejectedValue(new UserError('Credential is not available'));

		await expect(adapter.run(PROJECT_ID, slackNode(), {}, OPTIONS)).resolves.toEqual({
			status: 'refused',
			reason: 'credential_unavailable',
		});
	});

	it('answers "running" after the wait, and settles when the node ends', async () => {
		const { adapter, executor } = setup();
		let finish: (result: NodeExecutionResult) => void = () => {};
		executor.executeInline.mockReturnValue(
			new Promise<NodeExecutionResult>((resolve) => {
				finish = resolve;
			}),
		);

		const run = await adapter.run(PROJECT_ID, slackNode(), {}, { waitMs: 5 });

		expect(run.status).toBe('running');
		finish(success({}));
		await expect('finished' in run ? run.finished : undefined).resolves.toBeUndefined();
	});
});
