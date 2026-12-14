import { supplyModel } from '@n8n/ai-utilities';
import { passthroughEgressFilter } from '@n8n/backend-network/egress';
import { Container } from '@n8n/di';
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

import { buildChatModelNodeModel, findChatModelNodeType } from '../chat-model-node';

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
const credential = { id: 'cred-1', name: 'Vendor', type: 'vendorApi' };

function nodeType(
	output: NodeConnectionType,
	overrides: Partial<INodeTypeDescription> = {},
): INodeType {
	const description = {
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
		if (name === CHAT_NODE) return nodeType(NodeConnectionTypes.AiLanguageModel);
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
		).rejects.toThrow('No installed chat model node runs with the credential type "vendorApi"');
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
