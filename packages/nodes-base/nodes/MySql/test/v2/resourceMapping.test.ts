import type { Mock } from 'vitest';
import type { ILoadOptionsFunctions } from 'n8n-workflow';

import { MySqlV2 } from '../../v2/MySqlV2.node';
import { versionDescription } from '../../v2/actions/versionDescription';
import { getMappingColumns } from '../../v2/methods/resourceMapping';

vi.mock('../../v2/transport', () => ({ createPool: vi.fn() }));

import { createPool } from '../../v2/transport';

const columns = [
	{ Field: 'id', Type: 'int', Null: 'NO', Key: 'PRI', Default: null, Extra: 'auto_increment' },
	{ Field: 'email', Type: 'varchar(255)', Null: 'NO', Key: 'UNI', Default: null, Extra: '' },
	{ Field: 'tenant', Type: 'int', Null: 'NO', Key: 'MUL', Default: null, Extra: '' },
	{ Field: 'code', Type: 'varchar(8)', Null: 'YES', Key: '', Default: null, Extra: '' },
	{ Field: 'status', Type: "enum('new','it''s done')", Null: 'NO', Key: '', Default: 'new' },
	{ Field: 'slug', Type: 'varchar(32)', Null: 'YES', Key: 'UNI', Default: null, Extra: '' },
];

const indexes = [
	{ Key_name: 'PRIMARY', Non_unique: 0, Column_name: 'id' },
	{ Key_name: 'email', Non_unique: 0, Column_name: 'email' },
	{ Key_name: 'uq_pair', Non_unique: 0, Column_name: 'tenant' },
	{ Key_name: 'uq_pair', Non_unique: 0, Column_name: 'code' },
	{ Key_name: 'idx_status', Non_unique: 1, Column_name: 'status' },
	{ Key_name: 'uq_expr', Non_unique: 0, Column_name: null },
	{ Key_name: 'uq_slug_expr', Non_unique: 0, Column_name: 'slug' },
	{ Key_name: 'uq_slug_expr', Non_unique: 0, Column_name: null },
];

const setup = (
	operation: string,
	{ database = '', table = 'users', tableColumns = columns } = {},
) => {
	const query = vi.fn(async (sql: string) => [
		sql.startsWith('SHOW INDEX') ? indexes : tableColumns,
	]);
	const release = vi.fn();
	const end = vi.fn(async () => {});
	(createPool as Mock).mockResolvedValue({
		getConnection: async () => ({ query, release }),
		end,
	});
	const parameters: Record<string, unknown> = {
		operation,
		options: {},
		table,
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

	it('should be a resource mapping method of the node', () => {
		const node = new MySqlV2(versionDescription);

		expect(node.methods.resourceMapping.getMappingColumns).toBe(getMappingColumns);
	});

	it('should list every column as text, and every column can be matched on for update', async () => {
		const { context, query, release, end } = setup('update', { database: 'other_db' });

		const { fields } = await getMappingColumns.call(context);

		expect(query).toHaveBeenCalledTimes(1);
		expect(query).toHaveBeenCalledWith('SHOW COLUMNS FROM `users` FROM `other_db`');
		expect(release).toHaveBeenCalled();
		expect(end).toHaveBeenCalled();
		const field = (id: string, required: boolean, defaultMatch = false) => ({
			id,
			displayName: id,
			required,
			defaultMatch,
			display: true,
			canBeUsedToMatch: true,
			type: 'string',
		});
		expect(fields).toEqual([
			field('id', false, true),
			field('email', true),
			field('tenant', true),
			field('code', false),
			field('status', false),
			field('slug', false),
		]);
	});

	it('should mark only the columns of a unique index with one key part as matchable for upsert', async () => {
		const { context, query } = setup('upsert');

		const { fields } = await getMappingColumns.call(context);

		expect(query).toHaveBeenCalledWith('SHOW COLUMNS FROM `users` FROM `test_db`');
		expect(query).toHaveBeenCalledWith('SHOW INDEX FROM `users` FROM `test_db`');
		expect(Object.fromEntries(fields.map((field) => [field.id, field.canBeUsedToMatch]))).toEqual({
			id: true,
			email: true,
			tenant: false,
			code: false,
			status: false,
			slug: false,
		});
	});

	it('should not pick a default match for a primary key of more than one column', async () => {
		const { context } = setup('update', {
			tableColumns: columns.map((column) =>
				column.Field === 'email' ? { ...column, Key: 'PRI' } : column,
			),
		});

		const { fields } = await getMappingColumns.call(context);

		expect(fields.filter((field) => field.defaultMatch)).toEqual([]);
	});

	it('should read the database from the table name when Database is empty', async () => {
		const { context, query } = setup('upsert', { table: 'other_db.items' });

		await getMappingColumns.call(context);

		expect(query).toHaveBeenCalledWith('SHOW COLUMNS FROM `other_db`.`items`');
		expect(query).toHaveBeenCalledWith('SHOW INDEX FROM `other_db`.`items`');
	});

	it('should keep a backticked table name with a dot from the table picker as one name', async () => {
		const { context, query } = setup('upsert', { table: '`other_db.items`' });

		await getMappingColumns.call(context);

		expect(query).toHaveBeenCalledWith('SHOW COLUMNS FROM `other_db.items` FROM `test_db`');
		expect(query).toHaveBeenCalledWith('SHOW INDEX FROM `other_db.items` FROM `test_db`');
	});

	it('should close the pool when the query fails', async () => {
		const { context, query, release, end } = setup('update');
		query.mockRejectedValueOnce(new Error("Table 'users' doesn't exist"));

		await expect(getMappingColumns.call(context)).rejects.toThrow("doesn't exist");
		expect(release).toHaveBeenCalled();
		expect(end).toHaveBeenCalled();
	});
});
