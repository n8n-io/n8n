import { constructExecutionMetaData, returnJsonArray } from 'n8n-core';
import type { IDataObject, IExecuteFunctions, INode, INodeExecutionData } from 'n8n-workflow';
import { mock, mockDeep } from 'vitest-mock-extended';

import { Elasticsearch } from '../Elasticsearch.node';
import { elasticsearchApiRequest } from '../GenericFunctions';

vi.mock('../GenericFunctions', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../GenericFunctions')>();
	return { ...actual, elasticsearchApiRequest: vi.fn() };
});

type Params = Record<string, unknown>;

// Mock IExecuteFunctions directly so each input item resolves its own
// parameter values, the way per-item expressions do at runtime.
const run = async (operation: string, perItem: Params[], json: IDataObject[] = []) => {
	const items: INodeExecutionData[] = perItem.map((_, i) => ({ json: json[i] ?? {} }));
	const ctx = mockDeep<IExecuteFunctions>();
	ctx.getInputData.mockReturnValue(items);
	ctx.getNode.mockReturnValue(mock<INode>({ typeVersion: 1 }));
	ctx.continueOnFail.mockReturnValue(false);
	ctx.helpers.returnJsonArray.mockImplementation(returnJsonArray);
	ctx.helpers.constructExecutionMetaData.mockImplementation(constructExecutionMetaData);
	ctx.getNodeParameter.mockImplementation(((name: string, i: number, fallback?: unknown) => {
		if (name === 'resource') return 'document';
		if (name === 'operation') return operation;
		return name in perItem[i] ? perItem[i][name] : fallback;
	}) as IExecuteFunctions['getNodeParameter']);

	return await new Elasticsearch().execute.call(ctx);
};

const requests = () => vi.mocked(elasticsearchApiRequest).mock.calls;

describe('Elasticsearch Node: per-item parameters', () => {
	beforeEach(() => {
		vi.mocked(elasticsearchApiRequest).mockReset();
	});

	it('document getAll uses each item’s limit and simplify settings', async () => {
		vi.mocked(elasticsearchApiRequest).mockResolvedValue({
			hits: { hits: [{ _id: 'a', _source: { title: 'A' } }] },
		});

		const result = await run('getAll', [
			{ indexId: 'idx', options: {}, returnAll: false, limit: 5, simple: true },
			{ indexId: 'idx', options: {}, returnAll: false, limit: 20, simple: false },
		]);

		expect(requests().map((call) => (call[3] as { size: number }).size)).toEqual([5, 20]);
		expect(result[0].map((item) => item.json)).toEqual([
			{ _id: 'a', title: 'A' },
			{ _id: 'a', _source: { title: 'A' } },
		]);
	});

	it('document getAll uses each item’s Return All setting', async () => {
		vi.mocked(elasticsearchApiRequest).mockResolvedValue({ hits: { hits: [] } });

		await run('getAll', [
			{ indexId: 'idx', options: {}, returnAll: true, simple: false },
			{ indexId: 'idx', options: {}, returnAll: false, limit: 5, simple: false },
		]);

		expect(requests().map((call) => (call[3] as { size: number }).size)).toEqual([10000, 5]);
	});

	it('document create uses each item’s data source setting', async () => {
		vi.mocked(elasticsearchApiRequest).mockResolvedValue({ result: 'created' });

		await run(
			'create',
			[
				{
					indexId: 'idx',
					additionalFields: {},
					dataToSend: 'defineBelow',
					'fieldsUi.fieldValues': [{ fieldId: 'title', fieldValue: 'Defined' }],
				},
				{
					indexId: 'idx',
					additionalFields: {},
					dataToSend: 'autoMapInputData',
					inputsToIgnore: '',
				},
			],
			[{}, { title: 'Mapped' }],
		);

		expect(requests().map((call) => call[2])).toEqual([{ title: 'Defined' }, { title: 'Mapped' }]);
	});

	it('document update uses each item’s data source setting', async () => {
		vi.mocked(elasticsearchApiRequest).mockResolvedValue({ result: 'updated' });

		await run(
			'update',
			[
				{
					indexId: 'idx',
					documentId: '1',
					dataToSend: 'defineBelow',
					'fieldsUi.fieldValues': [{ fieldId: 'title', fieldValue: 'Defined' }],
				},
				{
					indexId: 'idx',
					documentId: '2',
					dataToSend: 'autoMapInputData',
					inputsToIgnore: '',
				},
			],
			[{}, { title: 'Mapped' }],
		);

		expect(requests().map((call) => call[2])).toEqual([
			{ doc: { title: 'Defined' } },
			{ doc: { title: 'Mapped' } },
		]);
	});
});
