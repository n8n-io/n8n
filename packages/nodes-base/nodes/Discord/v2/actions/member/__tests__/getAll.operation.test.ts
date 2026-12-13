import type { IDataObject, IExecuteFunctions, INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import * as transport from '../../../transport';
import { execute } from '../getAll.operation';

vi.mock('../../../transport', () => ({
	discordApiRequest: vi.fn(),
}));

describe('Discord V2: member getAll', () => {
	const node: INode = {
		id: '1',
		name: 'Discord',
		type: 'n8n-nodes-base.discord',
		typeVersion: 2,
		position: [0, 0],
		parameters: {},
	};

	const createExecuteFunctions = (continueOnFail: boolean): IExecuteFunctions =>
		({
			getNodeParameter: vi.fn((name: string, _index: number, fallback?: unknown) => {
				if (name === 'returnAll') return false;
				if (name === 'limit') return 10;
				if (name === 'after') return '';
				return fallback;
			}),
			getNode: vi.fn(() => node),
			continueOnFail: vi.fn(() => continueOnFail),
			helpers: {
				returnJsonArray: vi.fn((data: IDataObject | IDataObject[]) =>
					Array.isArray(data) ? data.map((json) => ({ json })) : [{ json: data }],
				),
				constructExecutionMetaData: vi.fn(
					(
						inputData: Array<{ json: IDataObject }>,
						options: { itemData: { item: number } },
					) => inputData.map((item) => ({ ...item, pairedItem: options.itemData })),
				),
			},
		}) as unknown as IExecuteFunctions;

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('should return error output instead of throwing when continueOnFail is enabled', async () => {
		const apiError = Object.assign(new Error('Missing Access'), {
			description: '403 - {"message":"Missing Access","code":50001}',
		});
		vi.mocked(transport.discordApiRequest).mockRejectedValueOnce(apiError);

		const executeFunctions = createExecuteFunctions(true);
		const result = await execute.call(executeFunctions, '1168516062791340136');

		expect(result).toEqual([
			{
				json: {
					error: 'Missing Access',
					description: undefined,
				},
				pairedItem: { item: 0 },
			},
		]);
	});

	it('should throw when continueOnFail is disabled', async () => {
		const apiError = Object.assign(new Error('Missing Access'), {
			description: '403 - {"message":"Missing Access","code":50001}',
		});
		vi.mocked(transport.discordApiRequest).mockRejectedValueOnce(apiError);

		const executeFunctions = createExecuteFunctions(false);

		await expect(execute.call(executeFunctions, '1168516062791340136')).rejects.toThrow(
			NodeOperationError,
		);
	});
});
