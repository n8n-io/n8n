import type {
	DataTable,
	IDataTableProjectAggregateService,
	IExecuteFunctions,
	ListDataTableOptions,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { execute as createTable } from '../../actions/table/create.operation';
import { resolveDataTableId } from '../../common/utils';

const table = (id: string, name: string): DataTable => ({
	id,
	name,
	columns: [],
	projectId: 'project-1',
	createdAt: new Date(0),
	updatedAt: new Date(0),
});

function setup(tables: DataTable[]) {
	const ctx = mock<IExecuteFunctions>();
	const proxy = mock<IDataTableProjectAggregateService>();
	ctx.getNode.mockReturnValue({
		id: 'node-1',
		name: 'Data Table',
		type: 'n8n-nodes-base.dataTable',
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
	});
	const helpers = mock<IExecuteFunctions['helpers']>();
	ctx.helpers = {
		...helpers,
		getDataTableAggregateProxy: vi.fn().mockResolvedValue(proxy),
	};
	proxy.getManyAndCount.mockImplementation(
		async ({ filter, skip = 0, take }: ListDataTableOptions) => {
			const matches = tables.filter((entry) =>
				entry.name.toLowerCase().includes(String(filter?.name ?? '').toLowerCase()),
			);
			return {
				count: matches.length,
				data: matches.slice(skip, take === undefined ? undefined : skip + take),
			};
		},
	);
	return { ctx, proxy };
}

describe('Data Table exact name resolution', () => {
	it('should select the exact name instead of a substring collision', async () => {
		const { ctx } = setup([table('wrong', 'Customers Archive'), table('right', 'Customers')]);
		await expect(resolveDataTableId(ctx, { mode: 'name', value: 'Customers' })).resolves.toBe(
			'right',
		);
	});

	it('should reject a substring-only match', async () => {
		const { ctx } = setup([table('wrong', 'Customers Archive')]);
		await expect(resolveDataTableId(ctx, { mode: 'name', value: 'Customers' })).rejects.toThrow(
			'not found',
		);
	});

	it('should prefer an exact spelling to a differently cased name', async () => {
		const { ctx } = setup([table('wrong', 'CUSTOMERS'), table('right', 'Customers')]);
		await expect(resolveDataTableId(ctx, { mode: 'name', value: 'Customers' })).resolves.toBe(
			'right',
		);
	});

	it('should preserve unambiguous case-insensitive lookup', async () => {
		const { ctx } = setup([table('right', 'Customers')]);
		await expect(resolveDataTableId(ctx, { mode: 'name', value: 'CUSTOMERS' })).resolves.toBe(
			'right',
		);
	});

	it('should reject ambiguous case-insensitive matches', async () => {
		const { ctx } = setup([table('one', 'Customers'), table('two', 'CUSTOMERS')]);
		await expect(resolveDataTableId(ctx, { mode: 'name', value: 'customers' })).rejects.toThrow(
			'ambiguous',
		);
	});

	it('should find an exact match beyond the first page', async () => {
		const { ctx } = setup([
			...Array.from({ length: 101 }, (_, index) => table(String(index), 'Customers ' + index)),
			table('right', 'Customers'),
		]);
		await expect(resolveDataTableId(ctx, { mode: 'name', value: 'Customers' })).resolves.toBe(
			'right',
		);
	});
});

describe('Data Table reuse existing table', () => {
	it('should reuse an exact name even when a substring match appears first', async () => {
		const existing = table('right', 'Customers');
		const { ctx, proxy } = setup([table('wrong', 'Customers Archive'), existing]);
		ctx.getNodeParameter.mockImplementation((name: string) => {
			if (name === 'tableName') return 'Customers';
			if (name === 'options') return { createIfNotExists: true };
			return [];
		});
		proxy.createDataTable.mockResolvedValue(table('created', 'Customers'));

		await expect(createTable.call(ctx, 0)).resolves.toEqual([{ json: existing }]);
		expect(proxy.createDataTable).not.toHaveBeenCalled();
	});

	it('should preserve case-sensitive creation semantics', async () => {
		const { ctx, proxy } = setup([table('other', 'CUSTOMERS')]);
		const created = table('created', 'Customers');
		ctx.getNodeParameter.mockImplementation((name: string) => {
			if (name === 'tableName') return 'Customers';
			if (name === 'options') return { createIfNotExists: true };
			return [];
		});
		proxy.createDataTable.mockResolvedValue(created);

		await expect(createTable.call(ctx, 0)).resolves.toEqual([{ json: created }]);
		expect(proxy.createDataTable).toHaveBeenCalledWith({ name: 'Customers', columns: [] });
	});
});
