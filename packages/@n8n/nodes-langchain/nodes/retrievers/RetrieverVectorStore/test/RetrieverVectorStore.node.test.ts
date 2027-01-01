import { ContextualCompressionRetriever } from '@langchain/classic/retrievers/contextual_compression';
import { MemoryVectorStore } from '@langchain/classic/vectorstores/memory';
import type { BaseRetriever } from '@langchain/core/retrievers';
import type { BaseDocumentCompressor } from '@langchain/core/retrievers/document_compressors';
import { VectorStore } from '@langchain/core/vectorstores';
import type { ISupplyDataFunctions } from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';
import type { Mocked } from 'vitest';

import { RetrieverVectorStore } from '../RetrieverVectorStore.node';

// The published node loads LangChain through CommonJS. The connected store uses ESM.
vi.mock(
	'@langchain/core/vectorstores',
	async () => await import(require.resolve('@langchain/core/vectorstores')),
);

const mockLogger = {
	debug: vi.fn(),
	info: vi.fn(),
	warn: vi.fn(),
	error: vi.fn(),
};

describe('RetrieverVectorStore', () => {
	let retrieverNode: RetrieverVectorStore;
	let mockContext: Mocked<ISupplyDataFunctions>;

	beforeEach(() => {
		retrieverNode = new RetrieverVectorStore();
		mockContext = {
			logger: mockLogger,
			getNodeParameter: vi.fn(),
			getInputConnectionData: vi.fn(),
		} as unknown as Mocked<ISupplyDataFunctions>;
		vi.clearAllMocks();
	});

	describe('supplyData', () => {
		it('should create a retriever from a basic VectorStore', async () => {
			const mockVectorStore = Object.create(VectorStore.prototype) as VectorStore;
			mockVectorStore.asRetriever = vi.fn().mockReturnValue({ test: 'retriever' });

			mockContext.getNodeParameter.mockImplementation((param, _itemIndex, defaultValue) => {
				if (param === 'topK') return 4;
				return defaultValue;
			});

			mockContext.getInputConnectionData.mockResolvedValue(mockVectorStore);

			const result = await retrieverNode.supplyData.call(mockContext, 0);

			expect(mockContext.getInputConnectionData).toHaveBeenCalledWith(
				NodeConnectionTypes.AiVectorStore,
				0,
			);
			expect(mockVectorStore.asRetriever).toHaveBeenCalledWith(4);
			expect(result).toHaveProperty('response', { test: 'retriever' });
		});

		it('retrieves the closest document from an ESM vector store', async () => {
			const store = new MemoryVectorStore({
				embedDocuments: async () => [
					[1, 0],
					[0, 1],
				],
				embedQuery: async () => [0, 1],
			});
			await store.addDocuments([
				{ pageContent: 'first', metadata: {} },
				{ pageContent: 'second', metadata: {} },
			]);
			mockContext.getNodeParameter.mockReturnValue(1);
			mockContext.getInputConnectionData.mockResolvedValue(store);

			const { response } = await retrieverNode.supplyData.call(mockContext, 0);
			const documents = await (response as BaseRetriever).invoke('query');

			expect(documents.map((doc) => doc.pageContent)).toEqual(['second']);
		});

		it('should create a ContextualCompressionRetriever when input contains reranker and vectorStore', async () => {
			const mockVectorStore = Object.create(VectorStore.prototype) as VectorStore;
			mockVectorStore.asRetriever = vi.fn().mockReturnValue({ test: 'base-retriever' });

			const mockReranker = {} as BaseDocumentCompressor;

			const inputWithReranker = {
				reranker: mockReranker,
				vectorStore: mockVectorStore,
			};

			mockContext.getNodeParameter.mockImplementation((param, _itemIndex, defaultValue) => {
				if (param === 'topK') return 4;
				return defaultValue;
			});
			mockContext.getInputConnectionData.mockResolvedValue(inputWithReranker);

			const result = await retrieverNode.supplyData.call(mockContext, 0);

			expect(mockContext.getInputConnectionData).toHaveBeenCalledWith(
				NodeConnectionTypes.AiVectorStore,
				0,
			);
			expect(mockVectorStore.asRetriever).toHaveBeenCalledWith(4);
			expect(result.response).toBeInstanceOf(ContextualCompressionRetriever);
		});

		it('should create a ContextualCompressionRetriever with custom topK when using reranker', async () => {
			const mockVectorStore = Object.create(VectorStore.prototype) as VectorStore;
			mockVectorStore.asRetriever = vi.fn().mockReturnValue({ test: 'base-retriever' });

			const mockReranker = {} as BaseDocumentCompressor;

			const inputWithReranker = {
				reranker: mockReranker,
				vectorStore: mockVectorStore,
			};

			mockContext.getNodeParameter.mockImplementation((param, _itemIndex, defaultValue) => {
				if (param === 'topK') return 8;
				return defaultValue;
			});
			mockContext.getInputConnectionData.mockResolvedValue(inputWithReranker);

			const result = await retrieverNode.supplyData.call(mockContext, 0);

			expect(mockVectorStore.asRetriever).toHaveBeenCalledWith(8);
			expect(result.response).toBeInstanceOf(ContextualCompressionRetriever);
		});

		it('should use default topK value when parameter is not provided', async () => {
			const mockVectorStore = Object.create(VectorStore.prototype) as VectorStore;
			mockVectorStore.asRetriever = vi.fn().mockReturnValue({ test: 'retriever' });

			mockContext.getNodeParameter.mockImplementation((_param, _itemIndex, defaultValue) => {
				return defaultValue;
			});
			mockContext.getInputConnectionData.mockResolvedValue(mockVectorStore);

			await retrieverNode.supplyData.call(mockContext, 0);

			expect(mockContext.getNodeParameter).toHaveBeenCalledWith('topK', 0, 4);
			expect(mockVectorStore.asRetriever).toHaveBeenCalledWith(4);
		});
	});
});
