import { constructExecutionMetaData, returnJsonArray } from 'n8n-core';
import type { IDataObject, IExecuteFunctions, INode, INodeExecutionData } from 'n8n-workflow';
import { mock, mockDeep } from 'vitest-mock-extended';

import { supabaseApiRequest } from '../GenericFunctions';
import { Supabase } from '../Supabase.node';

vi.mock('../GenericFunctions', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../GenericFunctions')>();
	return { ...actual, supabaseApiRequest: vi.fn() };
});

type Params = Record<string, unknown>;

// Snapshot each request, since the node keeps mutating `qs` after a call.
let requests: Array<{ body: unknown; qs: IDataObject; filterString?: string }> = [];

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
		if (name === 'resource') return 'row';
		if (name === 'operation') return operation;
		if (name === 'tableId') return 'people';
		return name in perItem[i] ? perItem[i][name] : fallback;
	}) as IExecuteFunctions['getNodeParameter']);

	return await new Supabase().execute.call(ctx);
};

const condition = (keyName: string, keyValue: string) => ({
	keyName,
	condition: 'eq',
	keyValue,
});

describe('Supabase Node: per-item parameters', () => {
	beforeEach(() => {
		requests = [];
		vi.mocked(supabaseApiRequest)
			.mockReset()
			.mockImplementation(async (_method, _endpoint, body, qs, filterString) => {
				requests.push({ body, qs: { ...qs }, filterString });
				return Array.isArray(body) ? body : [{}];
			});
	});

	it('create uses each item’s data source setting', async () => {
		await run(
			'create',
			[
				{
					dataToSend: 'defineBelow',
					'fieldsUi.fieldValues': [{ fieldId: 'name', fieldValue: 'Defined' }],
				},
				{ dataToSend: 'autoMapInputData', inputsToIgnore: '' },
			],
			[{}, { name: 'Mapped' }],
		);

		expect(requests[0].body).toEqual([{ name: 'Defined' }, { name: 'Mapped' }]);
	});

	it('delete uses each item’s match type without leaking filters between items', async () => {
		await run('delete', [
			{
				filterType: 'manual',
				matchType: 'allFilters',
				'filters.conditions': [condition('id', '1')],
			},
			{
				filterType: 'manual',
				matchType: 'anyFilter',
				'filters.conditions': [condition('id', '2'), condition('id', '3')],
			},
		]);

		expect(requests.map((request) => request.qs)).toEqual([
			{ id: 'eq.1' },
			{ or: '(id.eq.2,id.eq.3)' },
		]);
	});

	it('update uses each item’s match type and data source setting', async () => {
		await run(
			'update',
			[
				{
					filterType: 'manual',
					matchType: 'allFilters',
					'filters.conditions': [condition('id', '1')],
					dataToSend: 'defineBelow',
					'fieldsUi.fieldValues': [{ fieldId: 'name', fieldValue: 'Defined' }],
				},
				{
					filterType: 'manual',
					matchType: 'anyFilter',
					'filters.conditions': [condition('id', '2'), condition('id', '3')],
					dataToSend: 'autoMapInputData',
					inputsToIgnore: '',
				},
			],
			[{}, { name: 'Mapped' }],
		);

		expect(requests).toEqual([
			{ body: { name: 'Defined' }, qs: { id: 'eq.1' } },
			{ body: { name: 'Mapped' }, qs: { or: '(id.eq.2,id.eq.3)' } },
		]);
	});

	it('getAll uses each item’s match type and limit', async () => {
		await run('getAll', [
			{
				filterType: 'manual',
				matchType: 'allFilters',
				'filters.conditions': [condition('id', '1'), condition('age', '30')],
				returnAll: false,
				limit: 5,
			},
			{
				filterType: 'manual',
				matchType: 'anyFilter',
				'filters.conditions': [condition('id', '2'), condition('id', '3')],
				returnAll: false,
				limit: 20,
			},
		]);

		expect(requests.map((request) => request.qs)).toEqual([
			{ and: '(id.eq.1,age.eq.30)', limit: 5 },
			{ or: '(id.eq.2,id.eq.3)', limit: 20 },
		]);
	});

	it.each(['delete', 'getAll', 'update'])('%s uses each item’s filter type', async (operation) => {
		const common = {
			returnAll: false,
			limit: 5,
			dataToSend: 'defineBelow',
			matchType: 'anyFilter',
			'filters.conditions': [condition('id', '1')],
			filterString: 'id=eq.2',
		};
		await run(operation, [
			{ ...common, filterType: 'manual' },
			{ ...common, filterType: 'string' },
		]);

		expect(requests.map(({ qs, filterString }) => ({ or: qs.or, filterString }))).toEqual([
			{ or: '(id.eq.1)', filterString: undefined },
			{ or: undefined, filterString: 'id=eq.2' },
		]);
	});

	it('getAll uses each item’s return all setting', async () => {
		await run('getAll', [
			{ filterType: 'none', returnAll: true },
			{ filterType: 'none', returnAll: false, limit: 1 },
		]);

		expect(requests.map((request) => request.qs.limit)).toEqual([undefined, 1]);
	});
});
