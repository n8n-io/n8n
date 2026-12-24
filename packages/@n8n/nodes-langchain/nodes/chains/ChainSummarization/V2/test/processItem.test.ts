import { loadSummarizationChain } from '@langchain/classic/chains';
import type { Document } from '@langchain/core/documents';
import {
	BINARY_ENCODING,
	type IBinaryData,
	type IExecuteFunctions,
	type INodeExecutionData,
} from 'n8n-workflow';

import { processItem } from '../processItem';

vi.mock('@langchain/classic/chains', () => ({
	loadSummarizationChain: vi.fn(),
}));

function textFile(content: string): IBinaryData {
	return {
		data: Buffer.from(content).toString(BINARY_ENCODING),
		mimeType: 'text/plain',
		fileName: 'file.txt',
	};
}

function createContext(items: INodeExecutionData[], binaryDataKeys: string[] = []) {
	return {
		getNode: () => ({ name: 'Summarization Chain', typeVersion: 2.1 }),
		getInputData: () => items,
		getInputConnectionData: async () => ({}),
		getExecutionCancelSignal: () => undefined,
		getNodeParameter: (name: string, itemIndex: number, fallback?: unknown) =>
			name === 'options.binaryDataKey' ? (binaryDataKeys[itemIndex] ?? fallback) : fallback,
		helpers: {
			assertBinaryData: (itemIndex: number, key: string) => {
				const binaryData = items[itemIndex].binary?.[key];
				if (!binaryData) throw new Error(`The item has no binary field '${key}'`);
				return binaryData;
			},
		},
	} as unknown as IExecuteFunctions;
}

describe('ChainSummarizationV2 processItem', () => {
	const invoke = vi.fn();

	beforeEach(() => {
		invoke.mockReset().mockResolvedValue({ output_text: 'summary' });
		vi.mocked(loadSummarizationChain).mockReturnValue({ invoke } as never);
	});

	async function summarize(ctx: IExecuteFunctions, items: INodeExecutionData[]) {
		const loaded: string[][] = [];
		for (const [itemIndex, item] of items.entries()) {
			await processItem(ctx, itemIndex, item, 'nodeInputBinary', 'none');
			const { input_documents: documents } = invoke.mock.lastCall?.[0] as {
				input_documents: Document[];
			};
			loaded.push(documents.map((document) => document.pageContent));
		}
		return loaded;
	}

	describe('with binary node input', () => {
		it('should load the file of each item once', async () => {
			const items: INodeExecutionData[] = [
				{ json: {}, binary: { data: textFile('AAA') } },
				{ json: {}, binary: { data: textFile('BBB') } },
				{ json: {}, binary: { data: textFile('CCC') } },
			];

			expect(await summarize(createContext(items), items)).toEqual([['AAA'], ['BBB'], ['CCC']]);
		});

		it('should load items that keep the file in different binary fields', async () => {
			const items: INodeExecutionData[] = [
				{ json: {}, binary: { data: textFile('AAA') } },
				{ json: {}, binary: { file: textFile('BBB') } },
			];

			expect(await summarize(createContext(items, ['data', 'file']), items)).toEqual([
				['AAA'],
				['BBB'],
			]);
		});

		it('should load only the configured binary field of an item', async () => {
			const items: INodeExecutionData[] = [
				{ json: {}, binary: { data: textFile('AAA'), other: textFile('ZZZ') } },
			];

			expect(await summarize(createContext(items), items)).toEqual([['AAA']]);
		});
	});
});
