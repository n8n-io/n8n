import { supplyModel } from '@n8n/ai-utilities';
import { passthroughEgressFilter } from '@n8n/backend-network/egress';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';
import {
	NodeConnectionTypes,
	type INodeType,
	type NodeConnectionType,
	type INodeProperties,
	type INodeTypeDescription,
	type ISupplyDataFunctions,
} from 'n8n-workflow';

import { CredentialTypes } from '@/credential-types';
import { EphemeralNodeExecutor } from '@/node-execution';
import { NodeTypes } from '@/node-types';
import { DynamicNodeParametersService } from '@/services/dynamic-node-parameters.service';

import {
	buildChatModelNodeModel,
	findChatModelNodeType,
	listChatModelNodeModels,
	listChatModelNodes,
} from '../chat-model-node';

/**
 * The model list reads the variables of the agent's project and the default parameters of the
 * node, as the node editor does when it fills the dropdown.
 */
function additionalDataWith(currentNodeParameters: object) {
	return { userId: 'user-1', projectId: 'project-1', currentNodeParameters };
}
vi.mock('@/workflow-execute-additional-data', () => ({
	getBase: vi.fn(async (options: object) => options),
}));

// The real function, spied on, so the model usage credential can be checked.
const { createOpenAiConfigModel } = vi.hoisted(() => ({ createOpenAiConfigModel: vi.fn() }));
vi.mock('@n8n/agents', async (importOriginal) => {
	const original = await importOriginal<typeof import('@n8n/agents')>();
	createOpenAiConfigModel.mockImplementation(original.createOpenAiConfigModel);
	return { ...original, createOpenAiConfigModel };
});

const CHAT_NODE = 'n8n-nodes-vendor.vendorChatModel';
const EMBEDDINGS_NODE = 'n8n-nodes-vendor.vendorEmbeddings';
const MISSING_NODE = 'n8n-nodes-vendor.removedNode';
const NODE_WITHOUT_SUPPLY_DATA = 'n8n-nodes-vendor.declarativeChatModel';
const NODE_WITH_TWO_CREDENTIALS = 'n8n-nodes-vendor.proxiedChatModel';
const NODE_WITH_AUTH_CHOICE = 'n8n-nodes-vendor.authChatModel';
const NODE_WITH_MODEL_LOCATOR = 'n8n-nodes-vendor.locatorChatModel';
const NODE_WITH_LIST_LOCATOR = 'n8n-nodes-vendor.listChatModel';
const NODE_WITH_SEARCHABLE_MODELS = 'n8n-nodes-vendor.searchableChatModel';
const NODE_WITH_LOADED_MODELS = 'n8n-nodes-vendor.loadedChatModel';
const NODE_WITH_FIXED_MODELS = 'n8n-nodes-vendor.fixedChatModel';
const NODE_WITH_ROUTED_MODELS = 'n8n-nodes-vendor.routedChatModel';
const BUILT_IN_CHAT_NODE = '@n8n/n8n-nodes-langchain.lmChatOpenAi';
const CUSTOM_CHAT_NODE = 'CUSTOM.gatewayChatModel';
const MODULE_CHAT_NODE = '@n8n/n8n-nodes-module.moduleChatModel';
const credential = { id: 'cred-1', name: 'Vendor', type: 'vendorApi' };

function nodeType(
	output: NodeConnectionType,
	overrides: Partial<INodeTypeDescription> = {},
): INodeType {
	const description = {
		displayName: 'Vendor Chat Model',
		version: [1, 1.1],
		outputs: [output],
		properties: [
			{ displayName: 'Model', name: 'model', type: 'string', default: '' },
			{ displayName: 'Region', name: 'region', type: 'string', default: 'eu' },
			{
				displayName: 'Endpoint',
				name: 'endpoint',
				type: 'string',
				default: 'v2',
				displayOptions: { show: { '@version': [1.1] } },
			},
			{
				displayName: 'Legacy Endpoint',
				name: 'legacyEndpoint',
				type: 'string',
				default: 'v1',
				displayOptions: { show: { '@version': [1] } },
			},
		],
		...overrides,
	} as INodeTypeDescription;
	return { description, supplyData: vi.fn() };
}

/** The plain `model` field shows only in version 1, so version 1.1 reads `modelName`. */
function modelLocatorNode(modes: INodeProperties['modes']): INodeType {
	return nodeType(NodeConnectionTypes.AiLanguageModel, {
		properties: [
			{ displayName: 'Region', name: 'region', type: 'string', default: 'eu' },
			{
				displayName: 'Model',
				name: 'model',
				type: 'string',
				default: 'legacy',
				displayOptions: { show: { '@version': [1] } },
			},
			{
				displayName: 'Model',
				name: 'modelName',
				type: 'resourceLocator',
				default: { mode: 'list', value: '' },
				modes,
			},
		],
	});
}

function givenInstalledNodes(supportedNodes: string[]) {
	const credentialTypes = mock<CredentialTypes>();
	credentialTypes.getSupportedNodes.mockReturnValue(supportedNodes);
	Container.set(CredentialTypes, credentialTypes);
	const nodeTypes = mock<NodeTypes>();
	nodeTypes.getByNameAndVersion.mockImplementation((name) => {
		if ([CHAT_NODE, BUILT_IN_CHAT_NODE, CUSTOM_CHAT_NODE, MODULE_CHAT_NODE].includes(name)) {
			return nodeType(NodeConnectionTypes.AiLanguageModel);
		}
		if (name === NODE_WITH_SEARCHABLE_MODELS) {
			return modelLocatorNode([
				{
					displayName: 'From List',
					name: 'list',
					type: 'list',
					typeOptions: { searchListMethod: 'searchModels' },
				},
				{ displayName: 'ID', name: 'id', type: 'string' },
			]);
		}
		if (name === NODE_WITH_ROUTED_MODELS) {
			return nodeType(NodeConnectionTypes.AiLanguageModel, {
				properties: [
					{
						displayName: 'Model',
						name: 'model',
						type: 'options',
						default: '',
						typeOptions: {
							loadOptions: { routing: { request: { method: 'GET', url: '/models' } } },
						},
					},
				],
			});
		}
		if (name === NODE_WITH_LOADED_MODELS || name === NODE_WITH_FIXED_MODELS) {
			const loaded = name === NODE_WITH_LOADED_MODELS;
			return nodeType(NodeConnectionTypes.AiLanguageModel, {
				properties: [
					{
						displayName: 'Model',
						name: 'model',
						type: 'options',
						default: '',
						...(loaded
							? { typeOptions: { loadOptionsMethod: 'listModels' } }
							: { options: [{ name: 'Vendor Mini', value: 'vendor-mini' }] }),
					},
				],
			});
		}
		if (name === EMBEDDINGS_NODE) return nodeType(NodeConnectionTypes.AiEmbedding);
		if (name === NODE_WITH_TWO_CREDENTIALS) {
			return nodeType(NodeConnectionTypes.AiLanguageModel, {
				credentials: [
					{ name: 'vendorApi', required: true },
					{ name: 'proxyApi', required: true },
				],
			});
		}
		if (name === NODE_WITH_AUTH_CHOICE) {
			const shownFor = (authentication: string) => ({ show: { authentication: [authentication] } });
			return nodeType(NodeConnectionTypes.AiLanguageModel, {
				credentials: [
					{ name: 'vendorApi', required: true, displayOptions: shownFor('apiKey') },
					{ name: 'vendorOAuth2Api', required: true, displayOptions: shownFor('oAuth2') },
					{ name: 'proxyApi' },
				],
				properties: [
					{
						displayName: 'Authentication',
						name: 'authentication',
						type: 'options',
						options: [],
						default: 'apiKey',
					},
				],
			});
		}
		if (name === NODE_WITH_MODEL_LOCATOR) {
			return modelLocatorNode([
				{ displayName: 'From List', name: 'list', type: 'list' },
				{ displayName: 'ID', name: 'id', type: 'string' },
			]);
		}
		if (name === NODE_WITH_LIST_LOCATOR) {
			return modelLocatorNode([
				{ displayName: 'From List', name: 'list', type: 'list' },
				{ displayName: 'URL', name: 'url', type: 'string' },
			]);
		}
		if (name === NODE_WITHOUT_SUPPLY_DATA) {
			return { description: nodeType(NodeConnectionTypes.AiLanguageModel).description };
		}
		throw new Error(`Unrecognized node type: ${name}`);
	});
	Container.set(NodeTypes, nodeTypes);
}

function suppliedOpenAiModel(baseUrl: string) {
	const ctx = mock<ISupplyDataFunctions>({
		helpers: { getSecureEgressFilter: () => passthroughEgressFilter },
	});
	return supplyModel(ctx, {
		type: 'openai',
		baseUrl,
		apiKey: 'key',
		model: 'vendor-large',
	}).response;
}

function givenExecutorSupplying(response: unknown, assertAllowedUrl = vi.fn()) {
	const executor = mock<EphemeralNodeExecutor>();
	executor.supplyLanguageModel.mockImplementation(
		async (_tool, onModel) =>
			await onModel(response, {
				egressFilter: passthroughEgressFilter,
				assertAllowedUrl,
				assertAllowedRequestUrl: vi.fn(),
			}),
	);
	Container.set(EphemeralNodeExecutor, executor);
	return executor;
}

describe('findChatModelNodeType', () => {
	it('picks the installed node that supplies a chat model for the credential type', () => {
		givenInstalledNodes([MISSING_NODE, EMBEDDINGS_NODE, NODE_WITHOUT_SUPPLY_DATA, CHAT_NODE]);

		expect(findChatModelNodeType('vendorApi')).toBe(CHAT_NODE);
	});

	it('skips a node that needs a second credential, which the agent cannot give', () => {
		givenInstalledNodes([NODE_WITH_TWO_CREDENTIALS]);

		expect(findChatModelNodeType('vendorApi')).toBeUndefined();
	});

	it('accepts a node whose other credentials are optional or hidden by the default authentication', () => {
		givenInstalledNodes([NODE_WITH_AUTH_CHOICE]);

		expect(findChatModelNodeType('vendorApi')).toBe(NODE_WITH_AUTH_CHOICE);
	});

	it('picks a chat model node from a custom extension', () => {
		givenInstalledNodes([CUSTOM_CHAT_NODE]);

		expect(findChatModelNodeType('gatewayApi')).toBe(CUSTOM_CHAT_NODE);
	});

	it.each([BUILT_IN_CHAT_NODE, MODULE_CHAT_NODE])(
		'skips %s, which the user did not install',
		(name) => {
			givenInstalledNodes([name]);

			expect(findChatModelNodeType('openAiApi')).toBeUndefined();
		},
	);

	it('finds no node when only other kinds of nodes read the credential type', () => {
		givenInstalledNodes([EMBEDDINGS_NODE]);

		expect(findChatModelNodeType('vendorApi')).toBeUndefined();
	});
});

describe('buildChatModelNodeModel', () => {
	it('runs the latest node version with its shown defaults and the model of the agent', async () => {
		givenInstalledNodes([CHAT_NODE]);
		const assertAllowedUrl = vi.fn();
		const executor = givenExecutorSupplying(
			suppliedOpenAiModel('https://api.vendor.example/v1'),
			assertAllowedUrl,
		);

		const model = await buildChatModelNodeModel({
			projectId: 'project-1',
			credential,
			model: 'community/vendor-large',
		});

		expect(model).toMatchObject({ provider: 'community', modelId: 'vendor-large' });
		expect(executor.supplyLanguageModel.mock.lastCall?.[0]).toEqual({
			projectId: 'project-1',
			nodeType: CHAT_NODE,
			nodeTypeVersion: 1.1,
			nodeParameters: { model: 'vendor-large', region: 'eu', endpoint: 'v2' },
			credentials: { vendorApi: { id: 'cred-1', name: 'Vendor' } },
		});
		expect(assertAllowedUrl).toHaveBeenCalledWith('https://api.vendor.example/v1');
		expect(createOpenAiConfigModel.mock.lastCall?.[2]).toMatchObject({
			modelUsageCredential: { id: 'cred-1' },
		});
	});

	it('sets the model in a resource locator in the ID mode', async () => {
		givenInstalledNodes([NODE_WITH_MODEL_LOCATOR]);
		const executor = givenExecutorSupplying(suppliedOpenAiModel('https://api.vendor.example/v1'));

		await buildChatModelNodeModel({
			projectId: 'project-1',
			credential,
			model: 'community/vendor-large',
		});

		expect(executor.supplyLanguageModel.mock.lastCall?.[0].nodeParameters).toEqual({
			region: 'eu',
			modelName: { __rl: true, mode: 'id', value: 'vendor-large' },
		});
	});

	it('sets the model in the first mode of a resource locator without an ID mode', async () => {
		givenInstalledNodes([NODE_WITH_LIST_LOCATOR]);
		const executor = givenExecutorSupplying(suppliedOpenAiModel('https://api.vendor.example/v1'));

		await buildChatModelNodeModel({ projectId: 'project-1', credential, model: 'community/x' });

		expect(executor.supplyLanguageModel.mock.lastCall?.[0].nodeParameters).toEqual({
			region: 'eu',
			modelName: { __rl: true, mode: 'list', value: 'x' },
		});
	});

	it('runs a node without a model field with its defaults only', async () => {
		givenInstalledNodes([NODE_WITH_AUTH_CHOICE]);
		const executor = givenExecutorSupplying(suppliedOpenAiModel('https://api.vendor.example/v1'));

		await buildChatModelNodeModel({ projectId: 'project-1', credential, model: 'community/x' });

		expect(executor.supplyLanguageModel.mock.lastCall?.[0].nodeParameters).toEqual({
			authentication: 'apiKey',
		});
	});

	it('refuses a credential type that no installed chat model node reads', async () => {
		givenInstalledNodes([EMBEDDINGS_NODE]);

		await expect(
			buildChatModelNodeModel({ projectId: 'project-1', credential, model: 'community/x' }),
		).rejects.toEqual(
			new UserError(
				'No installed node runs with the credential "Vendor". Install the community node of this credential, or select another model.',
			),
		);
	});

	it('refuses a node that does not supply an OpenAI-compatible config', async () => {
		givenInstalledNodes([CHAT_NODE]);
		givenExecutorSupplying({ invoke: vi.fn() });

		await expect(
			buildChatModelNodeModel({ projectId: 'project-1', credential, model: 'community/x' }),
		).rejects.toThrow(`The node "${CHAT_NODE}" does not supply an OpenAI-compatible model`);
	});

	it('refuses a base URL that the credential does not allow', async () => {
		givenInstalledNodes([CHAT_NODE]);
		givenExecutorSupplying(
			suppliedOpenAiModel('https://other.example/v1'),
			vi.fn(() => {
				throw new Error('Domain not allowed');
			}),
		);

		await expect(
			buildChatModelNodeModel({ projectId: 'project-1', credential, model: 'community/x' }),
		).rejects.toThrow('Domain not allowed');
	});
});

describe('listChatModelNodes', () => {
	it('lists each chat model node once, with the credential types that select it', () => {
		givenInstalledNodes([]);
		const supportedNodes: Record<string, string[]> = {
			vendorApi: [CHAT_NODE],
			gatewayApi: [CHAT_NODE],
			proxyApi: [NODE_WITH_TWO_CREDENTIALS],
			vendorEmbeddingsApi: [EMBEDDINGS_NODE],
			openAiApi: [BUILT_IN_CHAT_NODE],
		};
		const credentialTypes = mock<CredentialTypes>();
		credentialTypes.getKnownTypes.mockReturnValue(
			Object.fromEntries(
				Object.keys(supportedNodes).map((type) => [type, { className: type, sourcePath: '' }]),
			),
		);
		credentialTypes.getSupportedNodes.mockImplementation((type) => supportedNodes[type] ?? []);
		Container.set(CredentialTypes, credentialTypes);

		expect(listChatModelNodes()).toEqual([
			{
				nodeType: CHAT_NODE,
				displayName: 'Vendor Chat Model',
				credentialTypes: ['vendorApi', 'gatewayApi'],
			},
		]);
	});
});

describe('listChatModelNodeModels', () => {
	const vendorCredentials = { vendorApi: { id: 'cred-1', name: 'Vendor' } };

	function givenNodeParameters() {
		const service = mock<DynamicNodeParametersService>();
		Container.set(DynamicNodeParametersService, service);
		return service;
	}

	it('lists the models that the searchable model field of the node finds', async () => {
		givenInstalledNodes([NODE_WITH_SEARCHABLE_MODELS]);
		const service = givenNodeParameters();
		service.getResourceLocatorResults.mockResolvedValue({
			results: [{ name: 'Vendor Large', value: 'vendor-large' }],
		});

		const models = await listChatModelNodeModels({
			userId: 'user-1',
			projectId: 'project-1',
			credential,
		});

		expect(models).toEqual([{ name: 'Vendor Large', value: 'vendor-large' }]);
		expect(service.getResourceLocatorResults).toHaveBeenCalledWith(
			'searchModels',
			'parameters.modelName',
			additionalDataWith(expect.objectContaining({ region: 'eu' })),
			{ name: NODE_WITH_SEARCHABLE_MODELS, version: 1.1 },
			expect.objectContaining({ region: 'eu' }),
			vendorCredentials,
		);
	});

	it('lists the models that the load options method of the model field returns', async () => {
		givenInstalledNodes([NODE_WITH_LOADED_MODELS]);
		const service = givenNodeParameters();
		service.getOptionsViaMethodName.mockResolvedValue([{ name: 'Vendor Small', value: 1 }]);

		const models = await listChatModelNodeModels({
			userId: 'user-1',
			projectId: 'project-1',
			credential,
		});

		expect(models).toEqual([{ name: 'Vendor Small', value: '1' }]);
		expect(service.getOptionsViaMethodName).toHaveBeenCalledWith(
			'listModels',
			'parameters.model',
			additionalDataWith({ model: '' }),
			{ name: NODE_WITH_LOADED_MODELS, version: 1.1 },
			{ model: '' },
			vendorCredentials,
		);
	});

	it('lists the models that the declarative request of the model field returns', async () => {
		givenInstalledNodes([NODE_WITH_ROUTED_MODELS]);
		const service = givenNodeParameters();
		service.getOptionsViaLoadOptionsByPath.mockResolvedValue([
			{ name: 'mistral-small-4', value: 'mistral-small-4' },
		]);

		const models = await listChatModelNodeModels({
			userId: 'user-1',
			projectId: 'project-1',
			credential,
		});

		expect(models).toEqual([{ name: 'mistral-small-4', value: 'mistral-small-4' }]);
		expect(service.getOptionsViaLoadOptionsByPath).toHaveBeenCalledWith(
			'parameters.model',
			additionalDataWith({ model: '' }),
			{ name: NODE_WITH_ROUTED_MODELS, version: 1.1 },
			{ model: '' },
			vendorCredentials,
		);
	});

	it('skips a model whose id an agent cannot save', async () => {
		givenInstalledNodes([NODE_WITH_ROUTED_MODELS]);
		const service = givenNodeParameters();
		service.getOptionsViaLoadOptionsByPath.mockResolvedValue([
			{ name: 'Llama 3 70B', value: 'Llama 3 70B' },
			{ name: 'Broken', value: ' Llama 3' },
		]);

		const models = await listChatModelNodeModels({
			userId: 'user-1',
			projectId: 'project-1',
			credential,
		});

		expect(models, 'an id with a leading space fails the model check of the agent').toEqual([
			{ name: 'Llama 3 70B', value: 'Llama 3 70B' },
		]);
	});

	it('lists the fixed options of the model field without a request', async () => {
		givenInstalledNodes([NODE_WITH_FIXED_MODELS]);
		const service = givenNodeParameters();

		const models = await listChatModelNodeModels({
			userId: 'user-1',
			projectId: 'project-1',
			credential,
		});

		expect(models).toEqual([{ name: 'Vendor Mini', value: 'vendor-mini' }]);
		expect(service.getOptionsViaMethodName).not.toHaveBeenCalled();
	});

	it('lists no models for a model field that the user types in', async () => {
		givenInstalledNodes([CHAT_NODE]);
		const service = givenNodeParameters();

		await expect(
			listChatModelNodeModels({ userId: 'user-1', projectId: 'project-1', credential }),
		).resolves.toEqual([]);
		expect(service.getResourceLocatorResults).not.toHaveBeenCalled();
	});

	it('refuses a credential type that no installed chat model node reads', async () => {
		givenInstalledNodes([EMBEDDINGS_NODE]);

		await expect(
			listChatModelNodeModels({ userId: 'user-1', projectId: 'project-1', credential }),
		).rejects.toEqual(
			new UserError(
				'No installed node runs with the credential "Vendor". Install the community node of this credential, or select another model.',
			),
		);
	});
});
