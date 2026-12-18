import type {
	IDataTableProjectService,
	IExecuteFunctions,
	INode,
	INodeExecutionData,
} from 'n8n-workflow';
import { ExpressionError, NodeApiError, NodeOperationError } from 'n8n-workflow';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { router } from '../actions/router';
import * as tableResource from '../actions/table/Table.resource';
import * as common from '../common/utils';

vi.mock('../common/utils', async (importOriginal) => ({
	...(await importOriginal<typeof import('../common/utils')>()),
	getDataTableProxyExecute: vi.fn(),
}));

const node: INode = {
	id: 'n',
	name: 'Data table',
	type: 'n8n-nodes-base.dataTable',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

const input = [{ json: { id: 0 } }, { json: { id: 1 } }, { json: { id: 2 } }];

type Path = 'table' | 'bulk' | 'row';

describe('Data table router error handling', () => {
	const insertRows = vi.fn();
	let listExecute: MockInstance<typeof tableResource.list.execute>;
	const proxy = { insertRows } as unknown as IDataTableProjectService;

	function setup(path: Path, continueOnFail: boolean, mappedValue: unknown = 'ok') {
		const ctx = mock<IExecuteFunctions>();
		ctx.getNode.mockReturnValue(node);
		ctx.continueOnFail.mockReturnValue(continueOnFail);
		// Like the real implementation: only input index 0 exists
		ctx.getInputData.mockImplementation((inputIndex = 0) => (inputIndex === 0 ? input : []));
		Object.assign(ctx, {
			helpers: {
				getDataTableProxy: vi.fn(),
				constructExecutionMetaData: (data: INodeExecutionData[], { itemData }: never) =>
					data.map((d) => ({ ...d, pairedItem: itemData })),
			},
		});
		const resource = path === 'table' ? 'table' : 'row';
		const operation = path === 'table' ? 'list' : 'insert';
		ctx.getNodeParameter.mockImplementation(((name: string, i: number) => {
			if (name === 'resource') return resource;
			if (name === 'operation') return operation;
			if (name === 'dataTableId.value') return path === 'row' ? '={{ $json.table }}' : 'abc';
			if (name === 'columns.mappingMode') return 'defineBelow';
			if (name === 'columns.value') {
				// Throw the supplied error for the second item; return valid values for the others.
				if (mappedValue instanceof Error) {
					if (i === 1) throw mappedValue;
					return { name: 'ok' };
				}
				return { name: mappedValue };
			}
			return undefined;
		}) as IExecuteFunctions['getNodeParameter']);
		return ctx;
	}

	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(common.getDataTableProxyExecute).mockResolvedValue(proxy);
		insertRows.mockResolvedValue([]);
		listExecute = vi.spyOn(tableResource.list, 'execute').mockResolvedValue([]);
	});

	// Makes the underlying call fail for the given input item (bulk: the whole batch).
	// Other per-item calls succeed with one row each: { ok: <item index> }
	function failAt(path: Path, failing: number, error: unknown) {
		if (path === 'bulk') {
			insertRows.mockRejectedValue(error);
		} else {
			let call = 0;
			const fn = async () => {
				const i = call++;
				if (i === failing) throw error;
				return path === 'row' ? [{ ok: i }] : [{ json: { ok: i } }];
			};
			if (path === 'row') insertRows.mockImplementation(fn as never);
			else listExecute.mockImplementation(fn as never);
		}
	}

	const typed = new NodeOperationError(node, 'typed');
	const api = new NodeApiError(node, { message: 'api' });

	describe.each(['table', 'row'] as const)('per-item path: %s', (path) => {
		it.each([0, 2])('keeps typed error on item %i and processes the rest', async (failing) => {
			const ctx = setup(path, true);
			failAt(path, failing, typed);
			const [out] = await router.call(ctx);
			expect(out).toHaveLength(3);
			out.forEach((o, i) => {
				if (i === failing) {
					expect(o).toEqual({ json: input[i].json, pairedItem: { item: i }, error: typed });
					expect(o.error).toBe(typed);
				} else {
					expect(o).toEqual({ json: { ok: i }, pairedItem: { item: i } });
				}
			});
		});

		it.each([0, 2])('keeps NodeApiError on item %i', async (failing) => {
			const ctx = setup(path, true);
			failAt(path, failing, api);
			const [out] = await router.call(ctx);
			expect(out[failing].error).toBe(api);
		});

		it.each([0, 2])('wraps untyped error on item %i', async (failing) => {
			const ctx = setup(path, true);
			const cause = new Error('boom');
			failAt(path, failing, cause);
			const [out] = await router.call(ctx);
			expect(out[failing].json).toEqual(input[failing].json);
			expect(out[failing].pairedItem).toEqual({ item: failing });
			expect(out[failing].error).toBeInstanceOf(NodeOperationError);
			expect(out[failing].error?.cause).toBe(cause);
		});

		it('wraps a thrown undefined', async () => {
			const ctx = setup(path, true);
			failAt(path, 1, undefined);
			const [out] = await router.call(ctx);
			expect(out[1].error).toBeInstanceOf(NodeOperationError);
		});

		it('rethrows the original error when not continuing on fail', async () => {
			const ctx = setup(path, false);
			failAt(path, 1, typed);
			await expect(router.call(ctx)).rejects.toBe(typed);
		});
	});

	describe('bulk insert path', () => {
		it.each([
			['typed', typed],
			['api', api],
		])('keeps %s error for every input item', async (_, error) => {
			const ctx = setup('bulk', true);
			failAt('bulk', 0, error);
			const [out] = await router.call(ctx);
			expect(out).toEqual(input.map((it, i) => ({ ...it, pairedItem: { item: i }, error })));
			out.forEach((o) => expect(o.error).toBe(error));
		});

		it('wraps untyped errors and a thrown undefined', async () => {
			const cause = new Error('boom');
			failAt('bulk', 0, cause);
			const [out] = await router.call(setup('bulk', true));
			expect(out).toHaveLength(3);
			out.forEach((o, i) => {
				expect(o.json).toEqual(input[i].json);
				expect(o.pairedItem).toEqual({ item: i });
				expect(o.error).toBeInstanceOf(NodeOperationError);
				expect(o.error?.cause).toBe(cause);
			});

			failAt('bulk', 0, undefined);
			const [out2] = await router.call(setup('bulk', true));
			out2.forEach((o) => expect(o.error).toBeInstanceOf(NodeOperationError));
		});

		it('does not call insertRows when a mapped expression fails', async () => {
			const expressionError = new ExpressionError('invalid value');
			const ctx = setup('bulk', true, expressionError);
			const [out] = await router.call(ctx);
			expect(insertRows).not.toHaveBeenCalled();
			expect(out).toHaveLength(3);
			out.forEach((o, i) => {
				expect(o.json).toEqual(input[i].json);
				expect(o.pairedItem).toEqual({ item: i });
				expect(o.error).toBeInstanceOf(NodeOperationError);
				expect(o.error?.cause).toBe(expressionError);
				expect(o.error?.message).toBe('invalid value');
			});
		});

		it('rethrows the original error when not continuing on fail', async () => {
			failAt('bulk', 0, typed);
			await expect(router.call(setup('bulk', false))).rejects.toBe(typed);
		});
	});
});
