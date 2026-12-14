import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { createServiceStack, type N8NStack } from 'n8n-containers';
import get from 'lodash/get';
import mysql2 from 'mysql2/promise';
import { constructExecutionMetaData } from 'n8n-core';
import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INode,
	INodeExecutionData,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import * as executeQuery from '../../v2/actions/database/executeQuery.operation';
import * as insert from '../../v2/actions/database/insert.operation';
import { router } from '../../v2/actions/router';
import type { MysqlNodeCredentials } from '../../v2/helpers/interfaces';
import { configureQueryRunner } from '../../v2/helpers/utils';
import { searchTables } from '../../v2/methods/listSearch';
import { getMappingColumns } from '../../v2/methods/resourceMapping';
import { createPool } from '../../v2/transport';

let stack: N8NStack;
let credentials: MysqlNodeCredentials;

beforeAll(async () => {
	stack = await createServiceStack({ services: ['mysql'] });
	const meta = stack.serviceResults.mysql!.meta as {
		externalHost: string;
		externalPort: number;
		database: string;
		username: string;
		password: string;
	};
	credentials = {
		host: meta.externalHost,
		port: meta.externalPort,
		database: meta.database,
		user: meta.username,
		password: meta.password,
		connectTimeout: 10000,
		ssl: false,
		sshTunnel: false,
	};
});

afterAll(async () => {
	await stack?.stop();
});

const node: INode = {
	id: '1',
	name: 'MySQL',
	typeVersion: 2.5,
	type: 'n8n-nodes-base.mySql',
	position: [0, 0],
	parameters: {},
};

function mockExecuteFunctions(
	params: IDataObject,
	creds: MysqlNodeCredentials,
	continueOnFail = false,
	items: INodeExecutionData[] = [{ json: {} }],
	typeVersion = node.typeVersion,
): IExecuteFunctions {
	return {
		// A dotted name reads a resource mapper part, such as columns.matchingColumns
		getNodeParameter: (name: string, _i: number, fallback?: unknown) =>
			(get(params, name) as unknown) ?? fallback,
		getNode: () => ({ ...node, typeVersion }),
		getInputData: () => items,
		continueOnFail: () => continueOnFail,
		getCredentials: async () => creds,
		addExecutionHints: () => {},
		helpers: {
			constructExecutionMetaData,
			// n8n-core does not export its copyInputItems
			copyInputItems: (inputItems: INodeExecutionData[], properties: string[]) =>
				inputItems.map(({ json }) =>
					Object.fromEntries(properties.map((property) => [property, json[property] ?? null])),
				),
			getSSHClient: () => {
				throw new Error('No SSH');
			},
		},
	} as unknown as IExecuteFunctions;
}

const badCreds: MysqlNodeCredentials = {
	host: 'invalid.host',
	port: 3306,
	database: 'x',
	user: 'x',
	password: 'x',
	connectTimeout: 1000,
	ssl: false,
	sshTunnel: false,
};

describe('MySQL Integration - NODE-4174', () => {
	test('happy path: SELECT against real MySQL', async () => {
		const params = {
			resource: 'database',
			operation: 'executeQuery',
			query: 'SELECT 1 as result',
			options: { queryBatching: 'single', nodeVersion: 2.5 },
		};

		const result = await router.call(mockExecuteFunctions(params, credentials));

		expect(result[0][0].json).toEqual({ result: 1 });
	});

	test('bad path: query error returns error item with continueOnFail', async () => {
		const params = {
			resource: 'database',
			operation: 'executeQuery',
			query: 'SELECT * FROM table_that_does_not_exist',
			options: { queryBatching: 'single', nodeVersion: 2.5 },
		};

		const result = await router.call(mockExecuteFunctions(params, credentials, true));

		expect(result[0][0].json).toHaveProperty('message');
	});

	test('connection error should return error item with continueOnFail', async () => {
		const params = {
			resource: 'database',
			operation: 'executeQuery',
			query: 'SELECT 1',
			options: { queryBatching: 'single', nodeVersion: 2.5 },
		};

		const result = await router.call(mockExecuteFunctions(params, badCreds, true));

		expect(result[0][0].json).toHaveProperty('error');
	});

	test('connection error throws when continueOnFail is false', async () => {
		const params = {
			resource: 'database',
			operation: 'executeQuery',
			query: 'SELECT 1',
			options: { queryBatching: 'single', nodeVersion: 2.5 },
		};

		await expect(router.call(mockExecuteFunctions(params, badCreds, false))).rejects.toThrow();
	});
});

describe('MySQL Integration - Select Start After', () => {
	const executeQuery = async (query: string) =>
		await router.call(
			mockExecuteFunctions(
				{
					resource: 'database',
					operation: 'executeQuery',
					query,
					options: { queryBatching: 'single', nodeVersion: 2.5 },
				},
				credentials,
			),
		);

	const selectPage = async (column: string, value: string) =>
		await router.call(
			mockExecuteFunctions(
				{
					resource: 'database',
					operation: 'select',
					table: 'paging_test',
					limit: 2,
					sort: {},
					startAfter: { values: { column, value } },
					options: { queryBatching: 'single', nodeVersion: 2.5 },
				},
				credentials,
			),
		);

	beforeAll(async () => {
		await executeQuery('DROP TABLE IF EXISTS paging_test');
		await executeQuery(
			'CREATE TABLE paging_test (id INT PRIMARY KEY, code VARCHAR(8) NOT NULL UNIQUE, grp INT, INDEX (grp))',
		);
		await executeQuery(
			"INSERT INTO paging_test (id, code, grp) VALUES (1,'g',1),(2,'f',1),(3,'e',1),(4,'d',1),(5,'c',1),(6,'b',1),(7,'a',1)",
		);
	});

	test('walks every row once over a unique non-primary column', async () => {
		const codes: string[] = [];
		let cursor = '';
		let pages = 0;

		while (true) {
			const rows = (await selectPage('code', cursor))[0];
			pages++;
			codes.push(...rows.map((row) => row.json.code as string));
			if (rows.length < 2) break;
			cursor = rows[rows.length - 1].json.code as string;
		}

		expect(codes).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
		expect(pages).toBe(4);
	});

	test('rejects a column without a single-column unique index', async () => {
		await expect(selectPage('grp', '')).rejects.toThrow('Column "grp" has no unique index');
	});
});

describe('MySQL Integration - Database parameter', () => {
	// The container user has grants on the credential database only
	const rootCredentials = (): MysqlNodeCredentials => ({
		...credentials,
		user: 'root',
		password: 'root_password',
	});

	const run = async (params: IDataObject, creds: MysqlNodeCredentials) =>
		await router.call(
			mockExecuteFunctions(
				{
					resource: 'database',
					options: { queryBatching: 'single', nodeVersion: 2.5 },
					...params,
				},
				creds,
			),
		);

	const searchTablesIn = async (database: string, creds: MysqlNodeCredentials) => {
		const params: IDataObject = { database, options: {} };
		return await searchTables.call({
			getCredentials: async () => creds,
			getNodeParameter: (name: string, fallback?: unknown) => params[name] ?? fallback,
		} as unknown as ILoadOptionsFunctions);
	};

	beforeAll(async () => {
		for (const query of [
			'CREATE DATABASE IF NOT EXISTS n8n_other',
			'DROP TABLE IF EXISTS n8n_other.items',
			'CREATE TABLE n8n_other.items (id INT PRIMARY KEY, name VARCHAR(16))',
		]) {
			await run({ operation: 'executeQuery', query }, rootCredentials());
		}
	});

	test('inserts into and selects from a database that is not the credential database', async () => {
		expect(credentials.database).not.toBe('n8n_other');

		await run(
			{
				operation: 'insert',
				database: 'n8n_other',
				table: 'items',
				dataMode: 'defineBelow',
				valuesToSend: {
					values: [
						{ column: 'id', value: 1 },
						{ column: 'name', value: 'first' },
					],
				},
			},
			rootCredentials(),
		);

		const result = await run(
			{ operation: 'select', database: 'n8n_other', table: 'items', returnAll: true },
			rootCredentials(),
		);

		expect(result[0].map((row) => row.json)).toEqual([{ id: 1, name: 'first' }]);
	});

	test('select rejects with the server error when the user cannot see the database', async () => {
		await expect(
			run(
				{ operation: 'select', database: 'n8n_other', table: 'items', returnAll: true },
				credentials,
			),
		).rejects.toThrow(/denied/i);
	});

	test('searchTables lists the tables of the chosen database', async () => {
		const { results } = await searchTablesIn('n8n_other', rootCredentials());

		expect(results.map(({ value }) => value)).toEqual(['items']);
	});

	test('searchTables rejects with the server error when the user cannot see the database', async () => {
		await expect(searchTablesIn('n8n_other', credentials)).rejects.toThrow(/denied/i);
	});

	test('searchTables rejects with the server error when the database does not exist', async () => {
		await expect(searchTablesIn('n8n_missing_db', rootCredentials())).rejects.toThrow(
			/Unknown database/,
		);
	});
});

describe('MySQL Integration - Update and Upsert with the Columns resource mapper', () => {
	let admin: mysql2.Connection;
	const table = 'mapper_test';
	const seedRows = [
		{ id: 1, email: 'ann@example.com', name: 'Ann', status: 'new' },
		{ id: 2, email: 'bob@example.com', name: 'Bob', status: 'new' },
	];

	const resetTable = async () => {
		await admin.query(`DROP TABLE IF EXISTS ${table}`);
		await admin.query(
			`CREATE TABLE ${table} (id INT PRIMARY KEY, email VARCHAR(64) NOT NULL UNIQUE, name VARCHAR(32), status ENUM('new','done') NOT NULL DEFAULT 'new', visits BIGINT NULL, tenant INT NULL, code VARCHAR(8) NULL, UNIQUE KEY uq_pair (tenant, code))`,
		);
		await admin.query(`INSERT INTO ${table} (id, email, name, status) VALUES ?`, [
			seedRows.map(({ id, email, name, status }) => [id, email, name, status]),
		]);
	};

	const selectRows = async () => {
		const [rows] = await admin.query<mysql2.RowDataPacket[]>(
			`SELECT id, email, name, status FROM ${table} ORDER BY id`,
		);
		return rows.map((row) => ({ ...row }));
	};

	// Runs the operation on a fresh table and returns the SQL it sent and the stored rows
	const run = async (
		typeVersion: number,
		params: IDataObject,
		items: IDataObject[] = [{}],
		continueOnFail = false,
	) => {
		await resetTable();
		const result = await router.call(
			mockExecuteFunctions(
				{
					resource: 'database',
					table,
					// The router writes nodeVersion into the options, so each run gets its own object
					options: { queryBatching: 'independently', detailedOutput: true },
					...params,
				},
				credentials,
				continueOnFail,
				items.map((json) => ({ json })),
				typeVersion,
			),
		);
		return {
			sql: result[0].map(({ json }) => json.sql),
			output: result[0].map(({ json }) => json),
			rows: await selectRows(),
		};
	};

	const mappingColumns = async (
		operation: string,
		tableName = table,
		creds: MysqlNodeCredentials = credentials,
	) => {
		const params: IDataObject = { operation, table: tableName, database: '', options: {} };
		return await getMappingColumns.call({
			getCredentials: async () => creds,
			getNodeParameter: (name: string, fallback?: unknown) => params[name] ?? fallback,
		} as unknown as ILoadOptionsFunctions);
	};

	beforeAll(async () => {
		admin = await mysql2.createConnection({
			host: credentials.host,
			port: credentials.port,
			user: credentials.user,
			password: credentials.password,
			database: credentials.database,
		});
		await resetTable();
	});

	afterAll(async () => {
		await admin.end();
	});

	describe('getMappingColumns', () => {
		const fieldsOf = async (operation: string) =>
			(await mappingColumns(operation)).fields.map(
				({ id, type, required, canBeUsedToMatch, defaultMatch }) => ({
					id,
					type,
					required,
					canBeUsedToMatch,
					defaultMatch,
				}),
			);

		test('lists the columns as text, and any column can be matched on for update', async () => {
			const field = (id: string, required: boolean, defaultMatch = false) => ({
				id,
				type: 'string',
				required,
				canBeUsedToMatch: true,
				defaultMatch,
			});
			expect(await fieldsOf('update')).toEqual([
				field('id', true, true),
				field('email', true),
				field('name', false),
				field('status', false),
				field('visits', false),
				field('tenant', false),
				field('code', false),
			]);
		});

		test('marks only the columns of a unique index with one column as matchable for upsert', async () => {
			const fields = await fieldsOf('upsert');

			expect(fields.filter((field) => field.canBeUsedToMatch).map(({ id }) => id)).toEqual([
				'id',
				'email',
			]);
		});

		test('reads the database from the table name when Database is empty', async () => {
			// The mysql system database has no mapper_test table
			const { fields } = await mappingColumns('upsert', `${credentials.database}.${table}`, {
				...credentials,
				user: 'root',
				password: 'root_password',
				database: 'mysql',
			});

			expect(fields.map(({ id }) => id)).toEqual([
				'id',
				'email',
				'name',
				'status',
				'visits',
				'tenant',
				'code',
			]);
		});
	});

	describe('update', () => {
		test('matches on a column that is in the mapped set', async () => {
			const result = await run(2.7, {
				operation: 'update',
				columns: {
					mappingMode: 'defineBelow',
					value: { id: 2, name: 'Bobby', status: 'done' },
					matchingColumns: ['id'],
				},
			});

			expect(result.sql).toEqual([
				"UPDATE `mapper_test` SET `name` = 'Bobby', `status` = 'done' WHERE `id` = 2",
			]);
			expect(result.output[0].data).toMatchObject({ affectedRows: 1 });
			expect(result.rows).toEqual([
				seedRows[0],
				{ id: 2, email: 'bob@example.com', name: 'Bobby', status: 'done' },
			]);
		});

		test('rejects a column to match on that is not in the mapped set and changes no row', async () => {
			await expect(
				run(2.7, {
					operation: 'update',
					columns: {
						mappingMode: 'defineBelow',
						value: { name: 'Nobody' },
						matchingColumns: ['id'],
					},
				}),
			).rejects.toThrow('The column to match on, "id", has no value');
			expect(await selectRows()).toEqual(seedRows);
		});

		test('sends the same SQL as v2.6 in auto-map mode', async () => {
			const items = [
				{ id: 1, name: 'Annie' },
				{ id: 2, name: 'Bobby', status: 'done' },
			];
			const legacy = await run(
				2.6,
				{ operation: 'update', dataMode: 'autoMapInputData', columnToMatchOn: 'id' },
				items,
			);
			const mapped = await run(
				2.7,
				{
					operation: 'update',
					columns: { mappingMode: 'autoMapInputData', value: null, matchingColumns: ['id'] },
				},
				items,
			);

			expect(mapped.sql).toEqual([
				"UPDATE `mapper_test` SET `name` = 'Annie' WHERE `id` = 1",
				"UPDATE `mapper_test` SET `name` = 'Bobby', `status` = 'done' WHERE `id` = 2",
			]);
			expect(mapped.sql).toEqual(legacy.sql);
			expect(mapped.rows).toEqual(legacy.rows);
		});

		test('sends the same SQL as v2.6 in manual mode', async () => {
			const legacy = await run(2.6, {
				operation: 'update',
				dataMode: 'defineBelow',
				columnToMatchOn: 'email',
				valueToMatchOn: 'bob@example.com',
				valuesToSend: { values: [{ column: 'name', value: 'Bobby' }] },
			});
			const mapped = await run(2.7, {
				operation: 'update',
				columns: {
					mappingMode: 'defineBelow',
					value: { email: 'bob@example.com', name: 'Bobby' },
					matchingColumns: ['email'],
				},
			});

			expect(mapped.sql).toEqual([
				"UPDATE `mapper_test` SET `name` = 'Bobby' WHERE `email` = 'bob@example.com'",
			]);
			expect(mapped.sql).toEqual(legacy.sql);
			expect(mapped.rows).toEqual(legacy.rows);
		});
	});

	describe('upsert', () => {
		const items = [
			{ id: 2, email: 'bob@example.com', name: 'Bobby' },
			{ id: 3, email: 'cat@example.com', name: 'Cat' },
		];
		const expectedRows = [
			seedRows[0],
			{ id: 2, email: 'bob@example.com', name: 'Bobby', status: 'new' },
			{ id: 3, email: 'cat@example.com', name: 'Cat', status: 'new' },
		];

		test('updates a row whose key exists and inserts a row whose key does not', async () => {
			const result = await run(
				2.7,
				{
					operation: 'upsert',
					columns: { mappingMode: 'autoMapInputData', value: null, matchingColumns: ['id'] },
				},
				items,
			);

			expect(result.sql).toEqual([
				"INSERT INTO `mapper_test`(`id`, `email`, `name`) VALUES(2,'bob@example.com','Bobby') ON DUPLICATE KEY UPDATE `email` = 'bob@example.com', `name` = 'Bobby'",
				"INSERT INTO `mapper_test`(`id`, `email`, `name`) VALUES(3,'cat@example.com','Cat') ON DUPLICATE KEY UPDATE `email` = 'cat@example.com', `name` = 'Cat'",
			]);
			// MySQL counts an updated row as 2 and an inserted row as 1
			expect(result.output.map(({ data }) => (data as IDataObject).affectedRows)).toEqual([2, 1]);
			expect(result.rows).toEqual(expectedRows);
		});

		test('sends the same SQL as v2.6 in auto-map mode', async () => {
			const legacy = await run(
				2.6,
				{ operation: 'upsert', dataMode: 'autoMapInputData', columnToMatchOn: 'email' },
				items,
			);
			const mapped = await run(
				2.7,
				{
					operation: 'upsert',
					columns: { mappingMode: 'autoMapInputData', value: null, matchingColumns: ['email'] },
				},
				items,
			);

			expect(mapped.sql).toEqual(legacy.sql);
			expect(mapped.rows).toEqual(legacy.rows);
			expect(mapped.rows).toEqual(expectedRows);
		});

		test('sends the same SQL as v2.6 in manual mode', async () => {
			const legacy = await run(2.6, {
				operation: 'upsert',
				dataMode: 'defineBelow',
				columnToMatchOn: 'email',
				valueToMatchOn: 'bob@example.com',
				valuesToSend: {
					values: [
						{ column: 'id', value: 2 },
						{ column: 'name', value: 'Bobby' },
					],
				},
			});
			const mapped = await run(2.7, {
				operation: 'upsert',
				columns: {
					mappingMode: 'defineBelow',
					value: { id: 2, name: 'Bobby', email: 'bob@example.com' },
					matchingColumns: ['email'],
				},
			});

			expect(mapped.sql).toEqual([
				"INSERT INTO `mapper_test`(`id`, `name`, `email`) VALUES(2,'Bobby','bob@example.com') ON DUPLICATE KEY UPDATE `id` = 2, `name` = 'Bobby'",
			]);
			expect(mapped.sql).toEqual(legacy.sql);
			expect(mapped.rows).toEqual(legacy.rows);
		});

		test.each([
			['missing', { id: 3, name: 'Cat' }],
			['null', { id: 3, name: 'Cat', email: null }],
		])('rejects a value to match on that is %s and changes no row', async (_case, value) => {
			await expect(
				run(2.7, {
					operation: 'upsert',
					columns: { mappingMode: 'defineBelow', value, matchingColumns: ['email'] },
				}),
			).rejects.toThrow('The column to match on, "email", has no value');
			expect(await selectRows()).toEqual(seedRows);
		});

		test.each(['update', 'upsert'])(
			'%s rejects a mapped set with only the column to match on',
			async (operation) => {
				await expect(
					run(2.7, {
						operation,
						columns: {
							mappingMode: 'defineBelow',
							value: { email: 'bob@example.com' },
							matchingColumns: ['email'],
						},
					}),
				).rejects.toThrow('There are no columns to update');
				expect(await selectRows()).toEqual(seedRows);
			},
		);
	});
});

describe('MySQL Integration - Insert with LOAD DATA', () => {
	let admin: mysql2.Connection;
	let tableCount = 0;

	const rootCredentials = (): MysqlNodeCredentials => ({
		...credentials,
		user: 'root',
		password: 'root_password',
	});

	const connect = async () =>
		await mysql2.createConnection({
			host: credentials.host,
			port: credentials.port,
			user: 'root',
			password: 'root_password',
			database: credentials.database,
		});

	const readGlobal = async (name: string) => {
		const [[row]] = await admin.query<mysql2.RowDataPacket[]>(`SELECT @@GLOBAL.${name} AS value`);
		return row.value as unknown;
	};

	// The container is reused, so every change to a global variable is undone.
	// `run` gets the value that a new connection sees.
	const withGlobal = async (
		name: string,
		value: string | number,
		run: (sessionValue: string) => Promise<void>,
	) => {
		const previous = await readGlobal(name);
		await admin.query(`SET GLOBAL ${name} = ?`, [value]);
		try {
			const fresh = await connect();
			const [[row]] = await fresh.query<mysql2.RowDataPacket[]>(`SELECT @@${name} AS value`);
			await fresh.end();
			await run(String(row.value));
		} finally {
			await admin.query(`SET GLOBAL ${name} = ?`, [previous]);
		}
	};

	const createTable = async (columns: string) => {
		const table = `load_data_${++tableCount}`;
		await admin.query(`DROP TABLE IF EXISTS ${table}`);
		await admin.query(`CREATE TABLE ${table} (${columns}) CHARACTER SET utf8mb4`);
		return table;
	};

	const selectRows = async (table: string) => {
		const [rows] = await admin.query<mysql2.RowDataPacket[]>(`SELECT * FROM ${table} ORDER BY 1`);
		return rows.map((row) => ({ ...row }));
	};

	const toItems = (rows: IDataObject[]) => rows.map((json) => ({ json }));

	const loadOptions = (skipOnConflict = false) => ({
		useLoadData: true,
		skipOnConflict,
		nodeVersion: 2.5,
	});

	const loadRows = async (
		table: string,
		rows: IDataObject[],
		skipOnConflict = false,
		creds = rootCredentials(),
	) =>
		await router.call(
			mockExecuteFunctions(
				{
					resource: 'database',
					operation: 'insert',
					table,
					dataMode: 'autoMapInputData',
					options: loadOptions(skipOnConflict),
				},
				creds,
				false,
				toItems(rows),
			),
		);

	// Runs Insert with LOAD DATA on or off, so a test can compare the stored values
	const insertWith = async (
		useLoadData: boolean,
		params: IDataObject,
		items: IDataObject[],
		skipOnConflict = false,
	) =>
		await router.call(
			mockExecuteFunctions(
				{
					resource: 'database',
					operation: 'insert',
					...params,
					options: { useLoadData, skipOnConflict, nodeVersion: 2.5 },
				},
				rootCredentials(),
				false,
				toItems(items),
			),
		);

	// Runs Insert and Execute Query on one pool, as the router does for each run
	const withSharedPool = async (
		table: string,
		run: (operations: {
			load: (rows: IDataObject[]) => Promise<INodeExecutionData[]>;
			query: (query: string) => Promise<INodeExecutionData[]>;
		}) => Promise<void>,
		poolOptions: IDataObject = {},
	) => {
		const nodeOptions = { ...loadOptions(), ...poolOptions };
		const context = (params: IDataObject, items: INodeExecutionData[]) =>
			mockExecuteFunctions({ ...params, options: nodeOptions }, rootCredentials(), false, items);
		const pool = await createPool.call(context({}, []), rootCredentials(), nodeOptions);
		try {
			await run({
				load: async (rows) => {
					const ctx = context({ table, dataMode: 'autoMapInputData' }, toItems(rows));
					const runQueries = configureQueryRunner.call(ctx, nodeOptions, pool);
					return await insert.execute.call(ctx, toItems(rows), runQueries, nodeOptions, pool);
				},
				query: async (query) => {
					const ctx = context({ query }, [{ json: {} }]);
					const runQueries = configureQueryRunner.call(ctx, nodeOptions, pool);
					return await executeQuery.execute.call(ctx, [{ json: {} }], runQueries, nodeOptions);
				},
			});
		} finally {
			await pool.end();
		}
	};

	const trickyValues = [
		'tab\there',
		'line\nfeed',
		'carriage\rreturn',
		'back\\slash',
		'nul\0byte',
		'\\N',
		'NULL',
		'',
		'trailing\\',
		'quote \' and "',
		'emoji 😀',
		null,
	];

	const manyRows = Array.from({ length: 1000 }, (_, id) => ({ id, v: `${id}`.padEnd(200, 'x') }));

	let previousLocalInfile: unknown;

	beforeAll(async () => {
		admin = await connect();
		previousLocalInfile = await readGlobal('local_infile');
		await admin.query('SET GLOBAL local_infile = ON');
	});

	afterAll(async () => {
		await admin.query('SET GLOBAL local_infile = ?', [previousLocalInfile]);
		await admin.end();
	});

	test.each([
		['the default sql_mode', ''],
		['NO_BACKSLASH_ESCAPES', 'NO_BACKSLASH_ESCAPES'],
	])('keeps tricky values unchanged with %s', async (_name, extraMode) => {
		const check = async (sqlMode = '') => {
			if (extraMode) expect(sqlMode.split(',')).toContain(extraMode);
			const table = await createTable('id INT PRIMARY KEY, v TEXT NULL');
			const rows = trickyValues.map((v, id) => ({ id, v }));

			const result = await loadRows(table, rows);

			expect(result[0][0].json).toEqual({ affectedRows: rows.length, warnings: [] });
			expect(await selectRows(table)).toEqual(rows);
		};

		if (!extraMode) return await check();
		const sqlMode = String(await readGlobal('sql_mode'));
		await withGlobal('sql_mode', [sqlMode, extraMode].filter(Boolean).join(','), check);
	});

	test('loads 1,000 rows of more than 64 KiB in one statement', async () => {
		const table = await createTable('id INT PRIMARY KEY, v VARCHAR(255)');

		const result = await loadRows(table, manyRows);

		expect(result[0]).toEqual([
			{
				json: { affectedRows: 1000, warnings: [] },
				pairedItem: manyRows.map((_, item) => ({ item })),
			},
		]);
		expect(await selectRows(table)).toEqual(manyRows);
	});

	test('loads more data than max_allowed_packet, because each chunk is a packet', async () => {
		await withGlobal('max_allowed_packet', 128 * 1024, async (session) => {
			expect(session).toBe('131072');
			const table = await createTable('id INT PRIMARY KEY, v VARCHAR(255)');

			const result = await loadRows(table, manyRows);

			expect(result[0][0].json).toEqual({ affectedRows: 1000, warnings: [] });
		});
	});

	test('fails and keeps the pool usable when the server aborts the stream', async () => {
		await withGlobal('max_allowed_packet', 1024, async (session) => {
			expect(session).toBe('1024');
			const table = await createTable('id INT PRIMARY KEY, v VARCHAR(255)');

			// The pool must stay usable after the stream stops. mysql2 also removes a connection
			// with a broken socket, so this does not prove that loadData destroys it.
			await withSharedPool(
				table,
				async ({ load, query }) => {
					// The socket error (EPIPE here) depends on when the server closes the connection
					await expect(load(manyRows)).rejects.toThrow(NodeOperationError);
					expect((await query('SELECT 1 AS ok'))[0].json).toEqual({ ok: 1 });
				},
				{ connectionLimit: 1 },
			);
			expect(await selectRows(table)).toEqual([]);
		});
	});

	test('loads an empty string into a table with one column', async () => {
		const table = await createTable('v VARCHAR(16) NOT NULL');
		const rows = [{ v: 'a' }, { v: '' }, { v: 'b' }];

		const result = await loadRows(table, rows);

		expect(result[0][0].json).toEqual({ affectedRows: 3, warnings: [] });
		expect((await selectRows(table)).map(({ v }) => v as string).sort()).toEqual(['', 'a', 'b']);
	});

	test.each([false, true])(
		'stores the same BIT values as INSERT, Skip on Conflict %s',
		async (skipOnConflict) => {
			const columns = 'id INT PRIMARY KEY, f BIT(1) NULL, w BIT(8) NULL';
			const rows = [
				{ id: 1, f: true, w: 1 },
				{ id: 2, f: false, w: 0 },
				{ id: 3, f: 1, w: 255 },
				{ id: 4, f: 0, w: true },
				{ id: 5, f: null, w: null },
			];
			const stored = async (useLoadData: boolean) => {
				const table = await createTable(columns);
				await insertWith(
					useLoadData,
					{ table, dataMode: 'autoMapInputData' },
					rows,
					skipOnConflict,
				);
				const [result] = await admin.query<mysql2.RowDataPacket[]>(
					`SELECT id, HEX(f) AS f, HEX(w) AS w FROM ${table} ORDER BY id`,
				);
				return result.map((row) => ({ ...row }));
			};

			const loaded = await stored(true);

			expect(loaded).toEqual(await stored(false));
			expect(loaded).toEqual([
				{ id: 1, f: '1', w: '1' },
				{ id: 2, f: '0', w: '0' },
				{ id: 3, f: '1', w: 'FF' },
				{ id: 4, f: '0', w: '1' },
				{ id: 5, f: null, w: null },
			]);
		},
	);

	test('loads BIT values into a table whose name has a quote, also with NO_BACKSLASH_ESCAPES', async () => {
		const sqlMode = String(await readGlobal('sql_mode'));
		await withGlobal('sql_mode', `${sqlMode},NO_BACKSLASH_ESCAPES`, async () => {
			const table = "it's";
			await admin.query("DROP TABLE IF EXISTS `it's`");
			await admin.query("CREATE TABLE `it's` (id INT PRIMARY KEY, w BIT(8))");

			const result = await loadRows(table, [{ id: 1, w: 1 }]);

			expect(result[0][0].json).toEqual({ affectedRows: 1, warnings: [] });
			const [[row]] = await admin.query<mysql2.RowDataPacket[]>("SELECT HEX(w) AS w FROM `it's`");
			expect(row.w).toBe('1');
		});
	});

	test('loads BIT values as a user with only INSERT rights', async () => {
		const table = await createTable('id INT PRIMARY KEY, f BIT(1), w BIT(8)');
		await admin.query("CREATE USER IF NOT EXISTS 'insert_only'@'%' IDENTIFIED BY 'insert_only'");
		await admin.query(`GRANT INSERT ON \`${credentials.database}\`.* TO 'insert_only'@'%'`);
		try {
			const creds = { ...credentials, user: 'insert_only', password: 'insert_only' };

			const result = await loadRows(table, [{ id: 1, f: true, w: 1 }], false, creds);

			expect(result[0][0].json).toEqual({ affectedRows: 1, warnings: [] });
			const [[row]] = await admin.query<mysql2.RowDataPacket[]>(
				`SELECT HEX(f) AS f, HEX(w) AS w FROM ${table}`,
			);
			expect({ ...row }).toEqual({ f: '1', w: '1' });
		} finally {
			await admin.query("DROP USER IF EXISTS 'insert_only'@'%'");
		}
	});

	test('stores a Manual Date value as INSERT does', async () => {
		const stored = async (useLoadData: boolean) => {
			const table = await createTable('id INT PRIMARY KEY, d DATETIME(3)');
			const valuesToSend = {
				values: [
					{ column: 'id', value: 1 },
					{ column: 'd', value: new Date(2024, 4, 6, 9, 8, 9, 7) },
				],
			};
			await insertWith(useLoadData, { table, dataMode: 'defineBelow', valuesToSend }, [{}]);
			const [[row]] = await admin.query<mysql2.RowDataPacket[]>(
				`SELECT DATE_FORMAT(d, '%Y-%m-%d %H:%i:%s.%f') AS d FROM ${table}`,
			);
			return row.d as string;
		};

		expect(await stored(true)).toBe('2024-05-06 09:08:09.007000');
		expect(await stored(false)).toBe('2024-05-06 09:08:09.007000');
	});

	describe('notes', () => {
		// More rows than the default max_error_count (1024), each with a rounding note
		const roundedRows = (bad?: number) =>
			Array.from({ length: 1100 }, (_, id) => ({ id, v: 1.005, n: id === bad ? 'x' : id }));

		test('loads more rows with notes than max_error_count, as a user without admin rights', async () => {
			const table = await createTable('id INT PRIMARY KEY, v DECIMAL(10,2), n INT');

			const result = await loadRows(table, roundedRows(), false, credentials);

			expect(result[0][0].json).toEqual({ affectedRows: 1100, warnings: [] });
		});

		test('rolls back and names a warning that comes after more notes than max_error_count', async () => {
			const table = await createTable('id INT PRIMARY KEY, v DECIMAL(10,2), n INT');

			await expect(loadRows(table, roundedRows(1050), false, credentials)).rejects.toMatchObject({
				message: 'LOAD DATA rejected rows: 1100 of 1100 inserted, 1 warnings',
				description: expect.stringMatching(/^Warning 1366: /),
			});
			expect(await selectRows(table)).toEqual([]);
		});

		test('returns only the warning, not the notes, with Skip on Conflict', async () => {
			const table = await createTable('id INT PRIMARY KEY, v DECIMAL(10,2), n INT');

			const result = await loadRows(table, roundedRows(1050), true, credentials);

			expect(result[0][0].json).toEqual({
				affectedRows: 1100,
				warnings: [expect.objectContaining({ Level: 'Warning', Code: 1366 })],
			});
		});
	});

	describe('rejected rows', () => {
		const duplicateKey = async () => {
			const table = await createTable('id INT PRIMARY KEY, name VARCHAR(16)');
			await admin.query(`INSERT INTO ${table} VALUES (1, 'old')`);
			return {
				table,
				rows: [
					{ id: 1, name: 'dup' },
					{ id: 2, name: 'new' },
				],
				code: 1062,
				keptWithSkip: [
					{ id: 1, name: 'old' },
					{ id: 2, name: 'new' },
				],
				before: [{ id: 1, name: 'old' }],
			};
		};

		const emptyIntoInt = async () => {
			const table = await createTable('id INT PRIMARY KEY, n INT');
			return {
				table,
				rows: [
					{ id: 1, n: '' },
					{ id: 2, n: 5 },
				],
				code: 1366,
				keptWithSkip: [
					{ id: 1, n: 0 },
					{ id: 2, n: 5 },
				],
				before: [],
			};
		};

		test.each([
			['a duplicate key', duplicateKey],
			["'' into an INT column", emptyIntoInt],
		])('rolls back %s with Skip on Conflict off', async (_name, setup) => {
			const { table, rows, before } = await setup();

			await expect(loadRows(table, rows)).rejects.toThrow('LOAD DATA rejected rows');
			expect(await selectRows(table)).toEqual(before);
		});

		test.each([
			['a duplicate key', duplicateKey],
			["'' into an INT column", emptyIntoInt],
		])('keeps the valid rows of %s with Skip on Conflict on', async (_name, setup) => {
			const { table, rows, code, keptWithSkip } = await setup();

			const result = await loadRows(table, rows, true);

			expect(result[0][0].json.warnings).toEqual([expect.objectContaining({ Code: code })]);
			expect(await selectRows(table)).toEqual(keptWithSkip);
		});
	});

	test('names local_infile when the server does not allow LOAD DATA LOCAL', async () => {
		await withGlobal('local_infile', 'OFF', async (session) => {
			expect(session).toBe('0');
			const table = await createTable('id INT PRIMARY KEY');

			await expect(loadRows(table, [{ id: 1 }])).rejects.toThrow('local_infile is OFF');
		});
	});

	test('Execute Query cannot send a file of the n8n host', async () => {
		const table = await createTable('v TEXT');

		await expect(
			router.call(
				mockExecuteFunctions(
					{
						resource: 'database',
						operation: 'executeQuery',
						query: `LOAD DATA LOCAL INFILE '/etc/hosts' INTO TABLE ${table} (v)`,
						options: { queryBatching: 'single', nodeVersion: 2.5 },
					},
					rootCredentials(),
				),
			),
		).rejects.toThrow('must provide streamFactory');
		expect(await selectRows(table)).toEqual([]);
	});

	test('Execute Query cannot send a file after Insert used LOAD DATA on the same pool', async () => {
		const table = await createTable('v TEXT');

		await withSharedPool(table, async ({ load, query }) => {
			expect((await load([{ v: 'loaded' }]))[0].json).toEqual({ affectedRows: 1, warnings: [] });
			await expect(
				query(`LOAD DATA LOCAL INFILE '/etc/hosts' INTO TABLE ${table} (v)`),
			).rejects.toThrow('must provide streamFactory');
		});
		expect(await selectRows(table)).toEqual([{ v: 'loaded' }]);
	});
});
