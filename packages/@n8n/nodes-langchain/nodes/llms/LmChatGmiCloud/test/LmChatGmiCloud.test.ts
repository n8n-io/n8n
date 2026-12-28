/* eslint-disable n8n-nodes-base/node-filename-against-convention */
/* eslint-disable @typescript-eslint/no-unsafe-assignment */
/* eslint-disable @typescript-eslint/unbound-method */
import { ChatOpenAI } from '@langchain/openai';
import { makeN8nLlmFailedAttemptHandler, getProxyAgent, aiClientFetch } from '@n8n/ai-utilities';
import { createMockExecuteFunction } from 'n8n-nodes-base/test/nodes/Helpers';
import type { INode, ISupplyDataFunctions } from 'n8n-workflow';
import type { Mocked } from 'vitest';

import { expectFetchReachesBoundedFetch } from '@utils/tests/bounded-fetch';
import { LmChatGmiCloud } from '../LmChatGmiCloud.node';

vi.mock('@langchain/openai');
vi.mock('@n8n/ai-utilities');

const MockedChatOpenAI = vi.mocked(ChatOpenAI);
const mockedMakeN8nLlmFailedAttemptHandler = vi.mocked(makeN8nLlmFailedAttemptHandler);
const mockedGetProxyAgent = vi.mocked(getProxyAgent);
const mockedAiClientFetch = vi.mocked(aiClientFetch);

describe('LmChatGmiCloud', () => {
	let node: LmChatGmiCloud;

	const mockNodeDef: INode = {
		id: '1',
		name: 'GMI Cloud Chat Model',
		typeVersion: 1,
		type: '@n8n/n8n-nodes-langchain.lmChatGmiCloud',
		position: [0, 0],
		parameters: {},
	};

	const setupMockContext = () => {
		const ctx = createMockExecuteFunction<ISupplyDataFunctions>(
			{},
			mockNodeDef,
		) as Mocked<ISupplyDataFunctions>;

		ctx.getCredentials = vi.fn().mockResolvedValue({
			apiKey: 'test-gmicloud-key',
			url: 'https://api.gmi-serving.com/v1',
		});
		ctx.getNode = vi.fn().mockReturnValue(mockNodeDef);
		ctx.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
			if (paramName === 'model') return 'deepseek-ai/DeepSeek-V3.2';
			if (paramName === 'options') return {};
			return undefined;
		});
		ctx.helpers.getSecureEgressFilter = vi.fn().mockReturnValue({});

		mockedMakeN8nLlmFailedAttemptHandler.mockReturnValue(vi.fn());
		mockedGetProxyAgent.mockReturnValue({} as never);
		return ctx;
	};

	beforeEach(() => {
		node = new LmChatGmiCloud();
		vi.clearAllMocks();
	});

	describe('description', () => {
		const modelProperties = () =>
			new LmChatGmiCloud().description.properties.filter((property) => property?.name === 'model');

		it('should use the GMI Cloud credential and expose version 1', () => {
			expect(node.description.version).toEqual([1]);
			expect(node.description.credentials).toEqual([{ name: 'gmiCloudApi', required: true }]);
		});

		it('should default to a catalog model and load the model list from /models', () => {
			const [property] = modelProperties();

			expect(property?.default).toBe('deepseek-ai/DeepSeek-V3.2');
			expect(property?.typeOptions?.loadOptions?.routing?.request).toEqual({
				method: 'GET',
				url: '/models',
			});
		});
	});

	describe('supplyData', () => {
		it('should wire the bounded aiClientFetch into ChatOpenAI', async () => {
			const ctx = setupMockContext();

			const result = await node.supplyData.call(ctx, 0);

			expect(ctx.getCredentials).toHaveBeenCalledWith('gmiCloudApi');
			await expectFetchReachesBoundedFetch(MockedChatOpenAI, mockedAiClientFetch);
			expect(MockedChatOpenAI).toHaveBeenCalledWith(
				expect.objectContaining({
					apiKey: 'test-gmicloud-key',
					model: 'deepseek-ai/DeepSeek-V3.2',
					configuration: expect.objectContaining({
						fetch: expect.any(Function),
						baseURL: 'https://api.gmi-serving.com/v1',
					}),
				}),
			);
			expect(result).toEqual({ response: expect.any(Object) });
		});
	});
});
