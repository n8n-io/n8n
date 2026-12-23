import { DATA_TABLE_COLUMN_ERROR_MESSAGE } from '../../../schemas/data-table.schema';
import { AddDataTableRowsDto } from '../add-data-table-rows.dto';

describe('AddDataTableRowsDto', () => {
	it('accepts rows keyed by valid column names', () => {
		const result = AddDataTableRowsDto.safeParse({ data: [{ name: 'a', count: 1 }] });

		expect(result.success).toBe(true);
	});

	it.each([[''], ['a'.repeat(64)]])('reports the column-name rule for the key %j', (key) => {
		const result = AddDataTableRowsDto.safeParse({ data: [{ [key]: 'a' }] });

		expect(result.error?.issues[0]?.message).toBe(DATA_TABLE_COLUMN_ERROR_MESSAGE);
	});

	it('reports the column-name rule for an invalid key', () => {
		const result = AddDataTableRowsDto.safeParse({ data: [{ 'my col': 'a' }] });

		expect(result.success).toBe(false);
		expect(result.error?.issues[0]).toMatchObject({
			path: ['data', 0, 'my col'],
			message: DATA_TABLE_COLUMN_ERROR_MESSAGE,
		});
	});
});
