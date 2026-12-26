import { mockDeep } from 'vitest-mock-extended';
import type { IExecuteFunctions, NodeParameterValueType } from 'n8n-workflow';
import { requestUrl } from 'n8n-workflow';

import { Baserow } from '../Baserow.node';

describe('Baserow > execute row ID handling', () => {
	const node = new Baserow();
	const tableId = 482710;
	const tablePath = `https://api.baserow.io/api/database/rows/table/${tableId}`;
	let executeFunctions: ReturnType<typeof mockDeep<IExecuteFunctions>>;

	const setup = (operation: string, rowId: string) => {
		const parameters: Record<string, NodeParameterValueType> = {
			operation,
			tableId,
			authentication: 'jwt',
			rowId,
			dataToSend: 'defineBelow',
		};
		executeFunctions.getNodeParameter.mockImplementation(
			(name: string, _index: number, fallback?: NodeParameterValueType) =>
				parameters[name] ?? fallback,
		);
	};

	const rowUris = () =>
		executeFunctions.helpers.requestWithAuthentication.mock.calls
			.map(([, options]) => String((options as { uri: string }).uri))
			.filter((uri) => uri.includes('/rows/'));

	beforeEach(() => {
		executeFunctions = mockDeep<IExecuteFunctions>();
		executeFunctions.getInputData.mockReturnValue([{ json: {} }]);
		executeFunctions.getCredentials.mockResolvedValue({ host: 'https://api.baserow.io' });
		executeFunctions.continueOnFail.mockReturnValue(false);
		executeFunctions.helpers.requestWithAuthentication.mockResolvedValue([]);
		executeFunctions.helpers.constructExecutionMetaData.mockReturnValue([]);
		executeFunctions.helpers.returnJsonArray.mockReturnValue([]);
	});

	it.each([
		{ returnAll: false, expectedCount: 3 },
		{ returnAll: true, expectedCount: 101 },
	])('uses the current item pagination parameters with Return All = $returnAll', async ({
		returnAll,
		expectedCount,
	}) => {
		const parameters: Record<string, NodeParameterValueType> = {
			operation: 'getAll',
			tableId,
			authentication: 'jwt',
			additionalOptions: {},
		};
		executeFunctions.getInputData.mockReturnValue([{ json: {} }, { json: {} }]);
		executeFunctions.getNodeParameter.mockImplementation((name, index, fallback) => {
			if (name === 'returnAll') return index === 1 && returnAll;
			if (name === 'limit') return index === 0 ? 1 : 3;
			return parameters[name] ?? fallback;
		});
		const firstPage = {
			results: Array.from({ length: 100 }, (_, index) => ({ id: index + 1 })),
			next: 'page2',
		};
		executeFunctions.helpers.requestWithAuthentication
			.mockResolvedValueOnce([])
			.mockResolvedValueOnce(firstPage)
			.mockResolvedValueOnce(firstPage)
			.mockResolvedValueOnce({ results: [{ id: 101 }], next: null });

		await node.execute.call(executeFunctions);

		const calls = executeFunctions.helpers.returnJsonArray.mock.calls;
		expect(calls).toHaveLength(2);
		expect(calls[0][0]).toEqual([{ id: 1 }]);
		expect(calls[1][0]).toEqual(
			Array.from({ length: expectedCount }, (_, index) => ({ id: index + 1 })),
		);
	});

	it.each([
		['get', 'GET'],
		['update', 'PATCH'],
		['delete', 'DELETE'],
	])('sends a row ID with a path separator as one segment for %s', async (operation, method) => {
		setup(operation, 'admin/users');

		await node.execute.call(executeFunctions);

		expect(executeFunctions.helpers.requestWithAuthentication).toHaveBeenLastCalledWith(
			'baserowApi',
			expect.objectContaining({
				method,
				uri: requestUrl`${tablePath}/admin%2Fusers/`,
			}),
		);
	});

	it.each(['get', 'update', 'delete'])('rejects a relative row ID for %s', async (operation) => {
		setup(operation, '..');

		await expect(node.execute.call(executeFunctions)).rejects.toThrow('Invalid identifier');

		expect(rowUris()).toEqual([]);
	});
});
