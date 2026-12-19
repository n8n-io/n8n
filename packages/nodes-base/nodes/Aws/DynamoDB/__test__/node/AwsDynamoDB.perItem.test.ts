import { constructExecutionMetaData, returnJsonArray } from 'n8n-core';
import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { mockDeep } from 'vitest-mock-extended';

import { AwsDynamoDB } from '../../AwsDynamoDB.node';
import { awsApiRequest } from '../../GenericFunctions';

vi.mock('../../GenericFunctions', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../GenericFunctions')>();
	return { ...actual, awsApiRequest: vi.fn(), awsApiRequestAllItems: vi.fn() };
});

type Params = Record<string, unknown>;

// Mock IExecuteFunctions directly so each input item can resolve its own
// parameter values, the way per-item expressions do at runtime.
const run = async (operation: string, perItem: Params[]) => {
	const items: INodeExecutionData[] = perItem.map(() => ({ json: {} }));
	const ctx = mockDeep<IExecuteFunctions>();
	ctx.getInputData.mockReturnValue(items);
	ctx.continueOnFail.mockReturnValue(false);
	ctx.helpers.returnJsonArray.mockImplementation(returnJsonArray);
	ctx.helpers.constructExecutionMetaData.mockImplementation(constructExecutionMetaData);
	ctx.getNodeParameter.mockImplementation(((name: string, i: number, fallback?: unknown) => {
		if (name === 'resource') return 'item';
		if (name === 'operation') return operation;
		return name in perItem[i] ? perItem[i][name] : fallback;
	}) as IExecuteFunctions['getNodeParameter']);

	return await new AwsDynamoDB().execute.call(ctx);
};

const requestBodies = () => vi.mocked(awsApiRequest).mock.calls.map((call) => call[3]);

describe('AWS DynamoDB Node: per-item parameters', () => {
	beforeEach(() => {
		vi.mocked(awsApiRequest).mockReset();
	});

	it('get uses each item’s table name and select', async () => {
		vi.mocked(awsApiRequest).mockResolvedValue({ Item: { id: { S: 'x' } } });

		await run('get', [
			{ tableName: 'table-a', select: 'ALL_ATTRIBUTES', simple: true, additionalFields: {} },
			{ tableName: 'table-b', select: 'SPECIFIC_ATTRIBUTES', simple: false, additionalFields: {} },
		]);

		expect(requestBodies()).toEqual([
			expect.objectContaining({ TableName: 'table-a', Select: 'ALL_ATTRIBUTES' }),
			expect.objectContaining({ TableName: 'table-b', Select: 'SPECIFIC_ATTRIBUTES' }),
		]);
	});

	it('get simplifies the response per item', async () => {
		vi.mocked(awsApiRequest).mockResolvedValue({ Item: { id: { S: 'x' } } });

		const [output] = await run('get', [
			{ tableName: 't', select: 'ALL_ATTRIBUTES', simple: false, additionalFields: {} },
			{ tableName: 't', select: 'ALL_ATTRIBUTES', simple: true, additionalFields: {} },
		]);

		expect(output.map((item) => item.json)).toEqual([{ id: { S: 'x' } }, { id: 'x' }]);
	});

	it('delete uses each item’s return values option', async () => {
		vi.mocked(awsApiRequest).mockResolvedValue({});

		await run('delete', [
			{ tableName: 't', returnValues: 'NONE', additionalFields: {} },
			{ tableName: 't', returnValues: 'ALL_OLD', additionalFields: {} },
		]);

		expect(requestBodies()).toEqual([
			expect.objectContaining({ ReturnValues: 'NONE' }),
			expect.objectContaining({ ReturnValues: 'ALL_OLD' }),
		]);
	});

	it('getAll uses each item’s limit', async () => {
		vi.mocked(awsApiRequest).mockResolvedValue({ Items: [] });

		await run('getAll', [
			{
				tableName: 't',
				select: 'ALL_ATTRIBUTES',
				scan: true,
				returnAll: false,
				limit: 5,
				options: {},
			},
			{
				tableName: 't',
				select: 'ALL_ATTRIBUTES',
				scan: true,
				returnAll: false,
				limit: 20,
				options: {},
			},
		]);

		expect(requestBodies()).toEqual([
			expect.objectContaining({ Limit: 5 }),
			expect.objectContaining({ Limit: 20 }),
		]);
	});
});
