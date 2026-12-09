import { supplyModel } from '@n8n/ai-utilities';
import { passthroughEgressFilter } from '@n8n/backend-network/egress';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';
import {
	NodeConnectionTypes,
	type INodeType,
	type NodeConnectionType,
	type INodeTypeDescription,
	type ISupplyDataFunctions,
} from 'n8n-workflow';

import { CredentialTypes } from '@/credential-types';
import { EphemeralNodeExecutor } from '@/node-execution';
import { NodeTypes } from '@/node-types';

import { buildChatModelNodeModel, findChatModelNodeType } from '../chat-model-node';

const CHAT_NODE = 'n8n-nodes-vendor.vendorChatModel';
const EMBEDDINGS_NODE = 'n8n-nodes-vendor.vendorEmbeddings';
const MISSING_NODE = 'n8n-nodes-vendor.removedNode';
const NODE_WITHOUT_SUPPLY_DATA = 'n8n-nodes-vendor.declarativeChatModel';
const credential = { id: 'cred-1', name: 'Vendor', type: 'vendorApi' };

function nodeType(output: NodeConnectionType): INodeType {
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
	} as INodeTypeDescription;
	return { description, supplyData: vi.fn() };
}

function givenInstalledNodes(supportedNodes: string[]) {
	const credentialTypes = mock<CredentialTypes>();
	credentialTypes.getSupportedNodes.mockReturnValue(supportedNodes);
	Container.set(CredentialTypes, credentialTypes);
	const nodeTypes = mock<NodeTypes>();
	nodeTypes.getByNameAndVersion.mockImplementation((name) => {
		if (name === CHAT_NODE) return nodeType(NodeConnectionTypes.AiLanguageModel);
		if (name === EMBEDDINGS_NODE) return nodeType(NodeConnectionTypes.AiEmbedding);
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
	});

	it('refuses a credential type that no installed chat model node reads', async () => {
		givenInstalledNodes([EMBEDDINGS_NODE]);

		await expect(
			buildChatModelNodeModel({ projectId: 'project-1', credential, model: 'community/x' }),
		).rejects.toThrow('No installed chat model node uses the credential type "vendorApi"');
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
