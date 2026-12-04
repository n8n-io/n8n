/* eslint-disable n8n-nodes-base/node-param-display-name-miscased */
import type { Mock } from 'vitest';
import type { ILoadOptionsFunctions } from 'n8n-workflow';

import { mapMySqlType } from '../../v2/helpers/utils';
import { getMappingColumns } from '../../v2/methods/resourceMapping';

vi.mock('../../v2/transport', () => ({ createPool: vi.fn() }));

import { createPool } from '../../v2/transport';

const columns = [
	{ Field: 'id', Type: 'int', Null: 'NO', Key: 'PRI', Default: null, Extra: 'auto_increment' },
	{ Field: 'email', Type: 'varchar(255)', Null: 'NO', Key: 'UNI', Default: null, Extra: '' },
	{ Field: 'tenant', Type: 'int', Null: 'NO', Key: 'MUL', Default: null, Extra: '' },
	{ Field: 'code', Type: 'varchar(8)', Null: 'YES', Key: '', Default: null, Extra: '' },
	{ Field: 'status', Type: "enum('new','it''s done')", Null: 'NO', Key: '', Default: 'new' },
];

const indexes = [
	{ Key_name: 'PRIMARY', Non_unique: 0, Column_name: 'id' },
	{ Key_name: 'email', Non_unique: 0, Column_name: 'email' },
	{ Key_name: 'uq_pair', Non_unique: 0, Column_name: 'tenant' },
	{ Key_name: 'uq_pair', Non_unique: 0, Column_name: 'code' },
	{ Key_name: 'idx_status', Non_unique: 1, Column_name: 'status' },
	{ Key_name: 'uq_expr', Non_unique: 0, Column_name: null },
];

const setup = (operation: string, database = '') => {
	const query = vi.fn(async (sql: string) => [sql.startsWith('SHOW INDEX') ? indexes : columns]);
	const release = vi.fn();
	const end = vi.fn(async () => {});
	(createPool as Mock).mockResolvedValue({
		getConnection: async () => ({ query, release }),
		end,
	});
	const parameters: Record<string, unknown> = {
		operation,
		options: {},
		table: 'users',
		database,
	};
	const context = {
		getCredentials: async () => ({ database: 'test_db' }),
		getNodeParameter: (name: string) => parameters[name],
	} as unknown as ILoadOptionsFunctions;
	return { context, query, release, end };
};

describe('MySQL v2 / resourceMapping / getMappingColumns', () => {
	beforeEach(() => vi.clearAllMocks());

	it('should list every column with its type, and every column can be matched on for update', async () => {
		const { context, query, release, end } = setup('update', 'other_db');

		const { fields } = await getMappingColumns.call(context);

		expect(query).toHaveBeenCalledTimes(1);
		expect(query).toHaveBeenCalledWith('SHOW COLUMNS FROM `users` FROM `other_db`');
		expect(release).toHaveBeenCalled();
		expect(end).toHaveBeenCalled();
		expect(fields).toEqual([
			{
				id: 'id',
				displayName: 'id',
				required: false,
				defaultMatch: true,
				display: true,
				canBeUsedToMatch: true,
				type: 'number',
			},
			{
				id: 'email',
				displayName: 'email',
				required: true,
				defaultMatch: false,
				display: true,
				canBeUsedToMatch: true,
				type: 'string',
			},
			{
				id: 'tenant',
				displayName: 'tenant',
				required: true,
				defaultMatch: false,
				display: true,
				canBeUsedToMatch: true,
				type: 'number',
			},
			{
				id: 'code',
				displayName: 'code',
				required: false,
				defaultMatch: false,
				display: true,
				canBeUsedToMatch: true,
				type: 'string',
			},
			{
				id: 'status',
				displayName: 'status',
				required: false,
				defaultMatch: false,
				display: true,
				canBeUsedToMatch: true,
				type: 'options',
				options: [
					{ name: 'new', value: 'new' },
					{ name: "it's done", value: "it's done" },
				],
			},
		]);
	});

	it('should mark only the columns of a unique index as matchable for upsert', async () => {
		const { context, query } = setup('upsert');

		const { fields } = await getMappingColumns.call(context);

		expect(query).toHaveBeenCalledWith('SHOW COLUMNS FROM `users` FROM `test_db`');
		expect(query).toHaveBeenCalledWith('SHOW INDEX FROM `users` FROM `test_db`');
		expect(Object.fromEntries(fields.map((field) => [field.id, field.canBeUsedToMatch]))).toEqual({
			id: true,
			email: true,
			tenant: true,
			code: true,
			status: false,
		});
	});

	it('should not pick a default match for a primary key of more than one column', async () => {
		const { context } = setup('update');
		columns[1].Key = 'PRI';
		try {
			const { fields } = await getMappingColumns.call(context);

			expect(fields.filter((field) => field.defaultMatch)).toEqual([]);
		} finally {
			columns[1].Key = 'UNI';
		}
	});

	it('should close the pool when the query fails', async () => {
		const { context, query, release, end } = setup('update');
		query.mockRejectedValueOnce(new Error("Table 'users' doesn't exist"));

		await expect(getMappingColumns.call(context)).rejects.toThrow("doesn't exist");
		expect(release).toHaveBeenCalled();
		expect(end).toHaveBeenCalled();
	});
});

describe('MySQL v2 / resourceMapping / mapMySqlType', () => {
	it.each([
		['int', 'number'],
		['int unsigned', 'number'],
		['tinyint(1)', 'number'],
		['smallint', 'number'],
		['mediumint', 'number'],
		['float', 'number'],
		['double', 'number'],
		['year', 'number'],
		['bigint', 'string'],
		['decimal(10,2)', 'string'],
		['varchar(255)', 'string'],
		['text', 'string'],
		['datetime(3)', 'string'],
		['timestamp', 'string'],
		['date', 'string'],
		['time', 'string'],
		['json', 'string'],
		["set('a','b')", 'string'],
		['bit(1)', 'string'],
		['INT', 'number'],
	])('should map %s to %s', (columnType, type) => {
		expect(mapMySqlType(columnType).type).toBe(type);
	});
});
