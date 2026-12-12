import { constructExecutionMetaData, returnJsonArray } from 'n8n-core';
import type { IExecuteFunctions, INode, INodeExecutionData } from 'n8n-workflow';
import { mock, mockDeep } from 'vitest-mock-extended';

import { intercomApiRequest } from '../GenericFunctions';
import { Intercom } from '../Intercom.node';

vi.mock('../GenericFunctions', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../GenericFunctions')>();
	return { ...actual, intercomApiRequest: vi.fn() };
});

type Params = Record<string, unknown>;

// Mock IExecuteFunctions directly so each input item resolves its own
// parameter values, the way per-item expressions do at runtime.
const run = async (resource: string, operation: string, perItem: Params[]) => {
	const items: INodeExecutionData[] = perItem.map(() => ({ json: {} }));
	const ctx = mockDeep<IExecuteFunctions>();
	ctx.getInputData.mockReturnValue(items);
	ctx.getNode.mockReturnValue(mock<INode>({ typeVersion: 1 }));
	ctx.continueOnFail.mockReturnValue(false);
	ctx.helpers.returnJsonArray.mockImplementation(returnJsonArray);
	ctx.helpers.constructExecutionMetaData.mockImplementation(constructExecutionMetaData);
	ctx.getNodeParameter.mockImplementation(((name: string, i: number, fallback?: unknown) => {
		if (name === 'resource') return resource;
		if (name === 'operation') return operation;
		return name in perItem[i] ? perItem[i][name] : fallback;
	}) as IExecuteFunctions['getNodeParameter']);

	return await new Intercom().execute.call(ctx);
};

// [endpoint, method, body, query] of each request
const requests = () =>
	vi
		.mocked(intercomApiRequest)
		.mock.calls.map(([endpoint, method, body, qs]) => [
			(endpoint as unknown as { value: string }).value,
			method,
			body,
			qs,
		]);

describe('Intercom Node: per-item lookup fields', () => {
	beforeEach(() => {
		vi.mocked(intercomApiRequest).mockReset().mockResolvedValue({ contacts: [] });
	});

	it('lead get uses each item’s Select By', async () => {
		await run('lead', 'get', [
			{ selectBy: 'email', value: 'a@example.com' },
			{ selectBy: 'id', value: '42' },
		]);

		expect(requests()).toEqual([
			['/contacts', 'GET', {}, { email: 'a@example.com' }],
			['/contacts/42', 'GET', undefined, undefined],
		]);
	});

	it('lead update uses each item’s Update By', async () => {
		const base = { additionalFields: {}, jsonParameters: false, customAttributesUi: {} };
		await run('lead', 'update', [
			{ ...base, updateBy: 'userId', value: 'u-1' },
			{ ...base, updateBy: 'id', value: '42' },
		]);

		expect(requests().map(([, , body]) => body)).toEqual([{ user_id: 'u-1' }, { id: '42' }]);
	});

	it('lead delete uses each item’s Delete By', async () => {
		await run('lead', 'delete', [
			{ deleteBy: 'userId', value: 'u-1' },
			{ deleteBy: 'id', value: '42' },
		]);

		expect(requests()).toEqual([
			['/contacts', 'DELETE', {}, { user_id: 'u-1' }],
			['/contacts/42', 'DELETE', undefined, undefined],
		]);
	});

	it('user get uses each item’s Select By', async () => {
		await run('user', 'get', [
			{ selectBy: 'userId', value: 'u-1' },
			{ selectBy: 'id', value: '42' },
		]);

		expect(requests().map(([endpoint]) => endpoint)).toEqual(['/users', '/users/42']);
	});
});
