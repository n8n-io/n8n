import type { Embeddings } from '@langchain/core/embeddings';
import { proxyFetch } from '@n8n/ai-utilities';
import { createResultOk } from '@n8n/utils/result';
import {
	requestUrl,
	type ILoadOptionsFunctions,
	type INode,
	type ISupplyDataFunctions,
	type NodeEgressFilter,
} from 'n8n-workflow';
import { mockDeep } from 'vitest-mock-extended';

import { EmbeddingsGoogleGemini } from '../EmbeddingsGoogleGemini.node';

vi.mock('@n8n/ai-utilities', async () => {
	const actual = await vi.importActual('@n8n/ai-utilities');
	return {
		...(actual as Record<string, unknown>),
		proxyFetch: vi.fn(),
	};
});

const mockedProxyFetch = vi.mocked(proxyFetch);

const nodeDef: INode = {
	id: '1',
	name: 'Embeddings Google Gemini',
	typeVersion: 1,
	type: '@n8n/n8n-nodes-langchain.embeddingsGoogleGemini',
	position: [0, 0],
	parameters: {},
};

describe('EmbeddingsGoogleGemini', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('model options', () => {
		const node = new EmbeddingsGoogleGemini();
		const context = mockDeep<ILoadOptionsFunctions>();

		beforeEach(() => {
			context.getCredentials.mockResolvedValue({ host: 'https://gemini.example.com' });
			context.getNode.mockReturnValue(nodeDef);
		});

		it('lists embedding models from later pages when the first page has none', async () => {
			context.helpers.httpRequestWithAuthentication
				.mockResolvedValueOnce({
					models: [{ name: 'models/gemini-2.5-flash' }],
					nextPageToken: 'second-page',
				})
				.mockResolvedValueOnce({
					models: [
						{ name: 'models/gemini-embedding-2', description: 'Multimodal embeddings' },
						{ name: 'models/gemini-3-flash' },
					],
					nextPageToken: 'third-page',
				})
				.mockResolvedValueOnce({
					models: [{ name: 'models/gemini-embedding-001', description: 'Text embeddings' }],
				});

			const options = await node.methods.loadOptions.listModels.call(context);

			expect(options).toEqual([
				{
					name: 'models/gemini-embedding-001',
					value: 'models/gemini-embedding-001',
					description: 'Text embeddings',
				},
				{
					name: 'models/gemini-embedding-2',
					value: 'models/gemini-embedding-2',
					description: 'Multimodal embeddings',
				},
			]);
			expect(context.helpers.httpRequestWithAuthentication).toHaveBeenCalledTimes(3);
			expect(context.helpers.httpRequestWithAuthentication).toHaveBeenNthCalledWith(
				2,
				'googlePalmApi',
				expect.objectContaining({
					method: 'GET',
					url: requestUrl`https://gemini.example.com/v1beta/models`,
					qs: { pageToken: 'second-page' },
				}),
			);
		});

		it('stops after the first page when the response has no next page token', async () => {
			context.helpers.httpRequestWithAuthentication.mockResolvedValueOnce({
				models: [{ name: 'models/gemini-embedding-001', description: 'Text embeddings' }],
			});

			const options = await node.methods.loadOptions.listModels.call(context);

			expect(options).toEqual([
				{
					name: 'models/gemini-embedding-001',
					value: 'models/gemini-embedding-001',
					description: 'Text embeddings',
				},
			]);
			expect(context.helpers.httpRequestWithAuthentication).toHaveBeenCalledTimes(1);
		});

		it('fails if the endpoint keeps returning a next page token', async () => {
			context.helpers.httpRequestWithAuthentication.mockResolvedValue({
				nextPageToken: 'same-token',
			});

			await expect(node.methods.loadOptions.listModels.call(context)).rejects.toThrow(
				'Google Gemini model list exceeded 50 pages',
			);
			expect(context.helpers.httpRequestWithAuthentication).toHaveBeenCalledTimes(50);
		});
	});

	it('should send embedding requests through the egress filter', async () => {
		const egressFilter: NodeEgressFilter = {
			validateUrl: vi.fn().mockResolvedValue(createResultOk(undefined)),
			validateConnectionHost: vi.fn().mockReturnValue(createResultOk(undefined)),
			createSecureLookup: vi.fn().mockReturnValue(vi.fn()),
			validateRedirectSync: vi.fn(),
		};
		const ctx = mockDeep<ISupplyDataFunctions>();
		ctx.helpers.withGatewayCreditsBackup.mockImplementation((_type, fetchFn) => fetchFn);
		ctx.getNode.mockReturnValue(nodeDef);
		ctx.getCredentials.mockResolvedValue({
			apiKey: 'test-key',
			host: 'https://gemini.example.com',
		});
		ctx.getNodeParameter.mockReturnValue('models/gemini-embedding-001');
		ctx.helpers.getSecureEgressFilter.mockReturnValue(egressFilter);
		mockedProxyFetch.mockResolvedValue(
			new Response(JSON.stringify({ embedding: { values: [0.1, 0.2] } }), { status: 200 }),
		);

		const { response } = await new EmbeddingsGoogleGemini().supplyData.call(ctx, 0);
		const result = await (response as Embeddings).embedQuery('hello');

		expect(result).toEqual([0.1, 0.2]);
		expect(mockedProxyFetch).toHaveBeenCalledWith(
			expect.objectContaining({
				input: 'https://gemini.example.com/v1beta/models/gemini-embedding-001:embedContent',
				egressFilter,
			}),
		);
	});

	it('should retry twice when the connection fails', async () => {
		vi.useFakeTimers();
		try {
			const ctx = mockDeep<ISupplyDataFunctions>();
			ctx.helpers.withGatewayCreditsBackup.mockImplementation((_type, fetchFn) => fetchFn);
			ctx.getNode.mockReturnValue(nodeDef);
			ctx.getCredentials.mockResolvedValue({ apiKey: 'test-key', host: 'https://gemini.test' });
			ctx.getNodeParameter.mockReturnValue('models/gemini-embedding-001');
			mockedProxyFetch.mockRejectedValue(new TypeError('fetch failed'));

			const { response } = await new EmbeddingsGoogleGemini().supplyData.call(ctx, 0);
			const result = (response as Embeddings).embedQuery('hello').catch((e: unknown) => e);
			await vi.runAllTimersAsync();

			expect(await result).toBeInstanceOf(Error);
			expect(mockedProxyFetch).toHaveBeenCalledTimes(3);
		} finally {
			vi.useRealTimers();
		}
	});
});
