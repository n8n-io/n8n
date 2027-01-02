import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { router } from '../actions/router';

// Return All hands the router all rows of one input item at once. With
// push(...rows) V8 exceeded the call stack after every page had already been
// fetched: at about 125,000 rows in n8n on Node 24, and between 200,000 and
// 500,000 in a vitest worker, which has a larger stack.
const ROWS = 500_000;

vi.mock('../actions/entity/getAll.operation', () => ({
	execute: vi.fn(
		async (): Promise<INodeExecutionData[]> =>
			Array.from({ length: ROWS }, (_, index) => ({
				json: { ID: index },
				pairedItem: { item: 0 },
			})),
	),
}));

describe('router with a large result', () => {
	it('passes 500,000 rows of one input item through', async () => {
		const parameters: Record<string, unknown> = {
			resource: 'entity',
			operation: 'getAll',
			advancedOptions: {},
		};
		const context = {
			getInputData: () => [{ json: {} }],
			getNode: () => ({ name: 'SAP OData' }),
			getNodeParameter: (name: string, _index: number, fallback: unknown) =>
				name in parameters ? parameters[name] : fallback,
			continueOnFail: () => false,
		} as unknown as IExecuteFunctions;

		const [items] = await router.call(context);

		expect(items).toHaveLength(ROWS);
		expect(items[ROWS - 1].json.ID).toBe(ROWS - 1);
	});
});
