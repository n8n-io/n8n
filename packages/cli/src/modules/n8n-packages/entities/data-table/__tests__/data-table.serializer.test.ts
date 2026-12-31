import type { DataTable } from '@n8n/backend-module-data-table';

import { DataTableSerializer } from '../data-table.serializer';

function makeDataTable(overrides: Partial<DataTable> = {}): DataTable {
	return {
		id: 'dt1',
		name: 'Customers',
		projectId: 'proj-1',
		project: undefined,
		columns: [],
		createdAt: new Date(),
		updatedAt: new Date(),
		...overrides,
	} as unknown as DataTable;
}

describe('DataTableSerializer', () => {
	const serializer = new DataTableSerializer();

	it('sorts columns by index regardless of input order', () => {
		const dataTable = makeDataTable({
			columns: [
				{ id: 'col2', name: 'age', type: 'number', index: 1 },
				{ id: 'col1', name: 'email', type: 'string', index: 0 },
			] as DataTable['columns'],
		});

		const serialized = serializer.serialize(dataTable);

		expect(serialized.columns.map((c) => c.name)).toEqual(['email', 'age']);
	});
});
