import { describe, test, expect, beforeAll, afterAll, beforeEach } from 'vitest';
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
import { searchDatabases, searchTables } from '../../v2/methods/listSearch';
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
	// Parameters of each item, read before the shared parameters
	itemParams: IDataObject[] = [],
): IExecuteFunctions {
	return {
		// A dotted name reads a resource mapper part, such as columns.matchingColumns
		getNodeParameter: (name: string, i: number, fallback?: unknown) =>
			(get(itemParams[i], name) as unknown) ?? (get(params, name) as unknown) ?? fallback,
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

	const loadOptionsFunctions = (creds: MysqlNodeCredentials, params: IDataObject) =>
		({
			getCredentials: async () => creds,
			getNodeParameter: (name: string, fallback?: unknown) => params[name] ?? fallback,
		}) as unknown as ILoadOptionsFunctions;

	const searchTablesIn = async (database: string, creds: MysqlNodeCredentials, filter?: string) =>
		await searchTables.call(loadOptionsFunctions(creds, { database, options: {} }), filter);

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

	test('searchTables and searchDatabases filter the names, also with a backslash in the filter', async () => {
		const tables = async (filter: string) =>
			(await searchTablesIn('n8n_other', rootCredentials(), filter)).results.map(
				({ value }) => value,
			);
		const databases = async (filter: string) =>
			(
				await searchDatabases.call(loadOptionsFunctions(rootCredentials(), { options: {} }), filter)
			).results.map(({ value }) => value);

		expect(await tables('tem')).toEqual(['items']);
		expect(await tables('i\\tems')).toEqual([]);
		expect(await databases('n8n_oth')).toEqual(['n8n_other']);
		expect(await databases('n8n\\oth')).toEqual([]);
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

describe('MySQL Integration - values under every sql_mode', () => {
	const QUOTE = "'";
	const DOUBLE_QUOTE = '"';
	const BACKSLASH = '\\';
	const SEPARATOR = ';';
	const LINE_BREAK = '\n';
	const LINE_COMMENT = '-- ';
	const MORE_TEXT = 'more text';
	const SENTINEL = 'plain text';

	const values: Array<[string, string]> = [
		['plain text', 'abc'],
		['a quote', `a${QUOTE}b`],
		[
			'a backslash, a quote and a separator',
			`${BACKSLASH}${QUOTE}${SEPARATOR} ${MORE_TEXT}${SEPARATOR} ${LINE_COMMENT}`,
		],
		[
			'two backslashes, a quote and a separator',
			`${BACKSLASH}${BACKSLASH}${QUOTE}${SEPARATOR} ${MORE_TEXT}${SEPARATOR} ${LINE_COMMENT}`,
		],
		['a trailing backslash', `a${BACKSLASH}`],
		[
			'line breaks around a separator',
			`${LINE_BREAK}${SEPARATOR}${LINE_BREAK}${MORE_TEXT}${SEPARATOR}`,
		],
		['backslash sequences', `${BACKSLASH}n${BACKSLASH}0${BACKSLASH}%${BACKSLASH}_${BACKSLASH}Z`],
		['control characters', '\r\t\0\x1a'],
		['double quotes and a backslash', `a${DOUBLE_QUOTE}b${BACKSLASH}${DOUBLE_QUOTE}c`],
		['non-ASCII text', 'é ü 日本 😀'],
	];

	const hex = (value: string) => Buffer.from(value, 'utf8').toString('hex').toUpperCase();

	const run = async (
		params: IDataObject,
		{
			itemParams = [{}],
			typeVersion = 2.5,
			continueOnFail = false,
		}: { itemParams?: IDataObject[]; typeVersion?: number; continueOnFail?: boolean } = {},
	) =>
		await router.call(
			mockExecuteFunctions(
				{ resource: 'database', ...params },
				credentials,
				continueOnFail,
				itemParams.map(() => ({ json: {} })),
				typeVersion,
				itemParams,
			),
		);

	const executeQuery = async (query: string) =>
		await run({ operation: 'executeQuery', query, options: { queryBatching: 'single' } });

	const storedHex = async () =>
		(await executeQuery('SELECT HEX(val) AS hex FROM value_text ORDER BY id'))[0].map(
			(item) => item.json.hex,
		);

	const pairedItems = (output: INodeExecutionData[][]) =>
		[
			...new Set(
				output[0].flatMap((item) =>
					[item.pairedItem ?? []].flat().map((paired) => (paired as { item: number }).item),
				),
			),
		].sort();

	const rootSql = async (sql: string) => {
		const result = await stack.serviceResults.mysql!.container.exec(
			// The MariaDB image has only the mariadb client
			[
				'sh',
				'-c',
				'exec "$(command -v mysql || command -v mariadb)" -h 127.0.0.1 -uroot -e "$0"',
				sql,
			],
			{ env: { MYSQL_PWD: 'root_password' } },
		);
		if (result.exitCode !== 0) throw new Error(result.output);
	};

	let originalGlobalMode: string | undefined;

	beforeAll(async () => {
		originalGlobalMode = (await executeQuery('SELECT @@GLOBAL.sql_mode AS mode'))[0][0].json
			.mode as string;
		await executeQuery(
			'CREATE TABLE IF NOT EXISTS value_text (id INT AUTO_INCREMENT PRIMARY KEY, val TEXT CHARACTER SET utf8mb4)',
		);
	});

	afterAll(async () => {
		if (originalGlobalMode !== undefined) {
			await rootSql(`SET GLOBAL sql_mode = '${originalGlobalMode}'`);
		}
	});

	beforeEach(async () => {
		await executeQuery('TRUNCATE TABLE value_text');
	});

	describe.each([
		['the default mode', ''],
		['NO_BACKSLASH_ESCAPES', 'NO_BACKSLASH_ESCAPES'],
		['ANSI', 'ANSI'],
	])('under %s', (_name, extraMode) => {
		beforeAll(async () => {
			const mode = extraMode ? `${originalGlobalMode},${extraMode}` : originalGlobalMode;
			await rootSql(`SET GLOBAL sql_mode = '${mode}'`);
			const sessionMode = (await executeQuery('SELECT @@SESSION.sql_mode AS mode'))[0][0].json
				.mode as string;
			if (extraMode === 'NO_BACKSLASH_ESCAPES') expect(sessionMode).toContain(extraMode);
			if (extraMode === 'ANSI') expect(sessionMode).toContain('ANSI_QUOTES');
		});

		describe.each([2.3, 2.5, 2.7])('at typeVersion %s', (typeVersion) => {
			describe.each(['single', 'independently', 'transaction'])('in %s mode', (queryBatching) => {
				test.each(values)('Insert stores %s as it is', async (_label, value) => {
					await run(
						{
							operation: 'insert',
							table: 'value_text',
							dataMode: 'defineBelow',
							options: { queryBatching },
						},
						{
							typeVersion,
							itemParams: [value, SENTINEL].map((val) => ({
								valuesToSend: { values: [{ column: 'val', value: val }] },
							})),
						},
					);

					expect(await storedHex()).toEqual([hex(value), hex(SENTINEL)]);
				});

				test.each(values)('Execute Query stores %s as it is', async (_label, value) => {
					const output = await run(
						{
							operation: 'executeQuery',
							query: 'INSERT INTO value_text (val) VALUES ($1)',
						},
						{
							typeVersion,
							itemParams: [value, SENTINEL].map((val) => ({
								options: { queryBatching, queryReplacement: [val] },
							})),
						},
					);

					expect(await storedHex()).toEqual([hex(value), hex(SENTINEL)]);
					expect(pairedItems(output)).toEqual([0, 1]);
				});
			});
		});

		describe.each(['single', 'independently', 'transaction'])('in %s mode', (queryBatching) => {
			const value = values[2][1];

			test('stores a value as it is after a SET statement in the same query', async () => {
				await run({
					operation: 'executeQuery',
					query:
						"SET SESSION sql_mode = CONCAT(@@SESSION.sql_mode, ',NO_BACKSLASH_ESCAPES'); INSERT INTO value_text (val) VALUES ($1)",
					options: { queryBatching, queryReplacement: [value] },
				});

				expect(await storedHex()).toEqual([hex(value)]);
			});
		});

		describe.each(['independently', 'transaction'])('in %s mode', (queryBatching) => {
			test('stores a value whole when the query text has comments with a quote', async () => {
				const value = `x${SEPARATOR} ${MORE_TEXT}${SEPARATOR} y`;
				await run({
					operation: 'executeQuery',
					query:
						"-- header note\nINSERT INTO value_text (val) VALUES ($1);\n-- the item's end\nSELECT 1",
					options: { queryBatching, queryReplacement: [value] },
				});

				expect(await storedHex()).toEqual([hex(value)]);
			});
		});

		test('ends a trailing line comment before the next query in single mode', async () => {
			const first = 'first';
			const second = `${LINE_BREAK}${SEPARATOR} ${MORE_TEXT}${SEPARATOR}`;
			await run(
				{ operation: 'executeQuery', options: { queryBatching: 'single' } },
				{
					itemParams: [
						{
							query: 'INSERT INTO value_text (val) VALUES ($1) -- first item',
							options: { queryBatching: 'single', queryReplacement: [first] },
						},
						{
							query: 'INSERT INTO value_text (val) VALUES ($1)',
							options: { queryBatching: 'single', queryReplacement: [second] },
						},
					],
				},
			);

			expect(await storedHex()).toEqual([hex(first), hex(second)]);
		});

		test('stores the value of each item when each query ends with a separator and a comment in single mode', async () => {
			const query = 'INSERT INTO value_text (val) VALUES ($1); -- note';
			const value = values[2][1];
			await run(
				{ operation: 'executeQuery', query, options: { queryBatching: 'single' } },
				{
					itemParams: [value, SENTINEL, value].map((val) => ({
						options: { queryBatching: 'single', queryReplacement: [val] },
					})),
				},
			);

			expect(await storedHex()).toEqual([hex(value), hex(SENTINEL), hex(value)]);
		});

		test('returns a clear error for query text that is not closed in single mode', async () => {
			const output = run(
				{ operation: 'executeQuery', options: { queryBatching: 'single' } },
				{
					itemParams: [
						{
							query: 'INSERT INTO value_text (val) VALUES ($1) /* note',
							options: { queryBatching: 'single', queryReplacement: [SENTINEL] },
						},
						{
							query: 'INSERT INTO value_text (val) VALUES ($1)',
							options: {
								queryBatching: 'single',
								queryReplacement: [`*/${SEPARATOR} ${MORE_TEXT}${SEPARATOR} #`],
							},
						},
					],
				},
			);

			await expect(output).rejects.toThrow(
				'Query text has a quote or a comment that is not closed',
			);
			expect(await storedHex()).toEqual([]);
		});
	});

	describe('query text with a quote after a backslash, under the default mode', () => {
		const query = `SELECT $1 AS a, 'a${BACKSLASH}${QUOTE}b' AS b`;

		beforeAll(async () => {
			await rootSql(`SET GLOBAL sql_mode = '${originalGlobalMode}'`);
		});

		test.each(['single', 'independently', 'transaction'])(
			'returns a clear error item in %s mode',
			async (queryBatching) => {
				const output = await run(
					{ operation: 'executeQuery', query, options: { queryBatching, queryReplacement: [1] } },
					{ continueOnFail: true },
				);

				expect(output[0][0].json.message).toBe('Query text has a quote that follows a backslash');
			},
		);

		test('throws a clear node error', async () => {
			const output = run({
				operation: 'executeQuery',
				query,
				options: { queryBatching: 'single', queryReplacement: [1] },
			});

			await expect(output).rejects.toThrow(NodeOperationError);
			await expect(output).rejects.toThrow('Query text has a quote that follows a backslash');
		});

		test('keeps working without query parameters', async () => {
			const output = await run({
				operation: 'executeQuery',
				query: `SELECT 'a${BACKSLASH}${QUOTE}b' AS b`,
				options: { queryBatching: 'single' },
			});

			expect(output[0][0].json).toEqual({ b: `a${QUOTE}b` });
		});
	});
});

describe('MySQL Integration - output of each batching mode', () => {
	const run = async (
		query: string,
		options: IDataObject,
		typeVersion: number,
		continueOnFail = false,
	) =>
		await router.call(
			mockExecuteFunctions(
				{ resource: 'database', operation: 'executeQuery', query, options },
				credentials,
				continueOnFail,
				[{ json: {} }],
				typeVersion,
			),
		);

	beforeAll(async () => {
		const setup = async (query: string) => await run(query, { queryBatching: 'single' }, 2.5);
		await setup('CREATE TABLE IF NOT EXISTS output_rows (id INT PRIMARY KEY, name VARCHAR(20))');
		await setup('DELETE FROM output_rows');
		await setup("INSERT INTO output_rows VALUES (1, 'one'), (2, 'two'), (3, 'three')");
		await setup(
			'CREATE PROCEDURE IF NOT EXISTS output_rows_proc() SELECT id, name FROM output_rows ORDER BY id',
		);
		await setup('CREATE TABLE IF NOT EXISTS output_log (id INT)');
	});

	const rows = [
		{ id: 1, name: 'one' },
		{ id: 2, name: 'two' },
		{ id: 3, name: 'three' },
	];

	// Keeps the row data and the affected row count, and drops the other server status fields
	const project = (value: unknown): unknown => {
		if (Array.isArray(value)) return value.map(project);
		if (value && typeof value === 'object') {
			if ('affectedRows' in value) return { affectedRows: value.affectedRows };
			return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, project(entry)]));
		}
		return value;
	};

	// The Detailed Output labels come from a split of the query text, as before
	const cases: Array<[string, string, { json: unknown[]; detailed: unknown[] }]> = [
		[
			'one SELECT with several rows',
			'SELECT id, name FROM output_rows ORDER BY id',
			{
				json: rows,
				detailed: [{ sql: 'SELECT id, name FROM output_rows ORDER BY id', data: rows }],
			},
		],
		[
			'one SELECT with no rows',
			'SELECT id FROM output_rows WHERE id < 0',
			{ json: [], detailed: [{ sql: 'SELECT id FROM output_rows WHERE id < 0', data: [] }] },
		],
		[
			'several statements',
			'CREATE TEMPORARY TABLE output_scratch (id INT); INSERT INTO output_scratch VALUES (1), (2); SELECT id FROM output_scratch ORDER BY id',
			{
				json: [{ id: 1 }, { id: 2 }],
				detailed: [
					{ sql: 'CREATE TEMPORARY TABLE output_scratch (id INT)', data: { affectedRows: 0 } },
					{ sql: 'INSERT INTO output_scratch VALUES (1), (2)', data: { affectedRows: 2 } },
					{ sql: 'SELECT id FROM output_scratch ORDER BY id', data: [{ id: 1 }, { id: 2 }] },
				],
			},
		],
		[
			// The existing shape: a CALL gives its rows and its own result as two items
			'a CALL that returns rows',
			'CALL output_rows_proc()',
			{
				json: [rows, { affectedRows: 0 }],
				detailed: [{ sql: 'CALL output_rows_proc()', data: [rows, { affectedRows: 0 }] }],
			},
		],
		[
			// A CALL adds a result, so the labels after it move by one
			'a CALL and a SELECT',
			'CALL output_rows_proc(); SELECT 1 AS b',
			{
				json: [...rows, { b: 1 }],
				detailed: [
					{ sql: 'CALL output_rows_proc()', data: rows },
					{ sql: 'SELECT 1 AS b', data: { affectedRows: 0 } },
					{ data: [{ b: 1 }] },
				],
			},
		],
		[
			'one INSERT',
			'INSERT INTO output_log VALUES (1)',
			{
				json: [{ success: true }],
				detailed: [{ sql: 'INSERT INTO output_log VALUES (1)', data: { affectedRows: 1 } }],
			},
		],
		[
			// The server gives one more result for a comment after the last ;
			'a SELECT and a comment after it',
			'SELECT id, name FROM output_rows ORDER BY id; -- note',
			{
				json: rows,
				detailed: [
					{ sql: 'SELECT id, name FROM output_rows ORDER BY id', data: rows },
					{ sql: '-- note', data: { affectedRows: 0 } },
				],
			},
		],
		[
			'an INSERT and a comment after it',
			'INSERT INTO output_log VALUES (2); -- note',
			{
				json: [{ success: true }],
				detailed: [
					{ sql: 'INSERT INTO output_log VALUES (2)', data: { affectedRows: 1 } },
					{ sql: '-- note', data: { affectedRows: 0 } },
				],
			},
		],
		[
			// Known label issue: the split does not skip the ; in the comment
			'a header comment with a separator before a SELECT',
			'/* note; more */ SELECT id, name FROM output_rows ORDER BY id',
			{ json: rows, detailed: [{ sql: '/* note', data: rows }] },
		],
		[
			'an executable comment before a SELECT',
			'/*!40101 SET NAMES utf8mb4 */; SELECT id, name FROM output_rows ORDER BY id',
			{
				json: rows,
				detailed: [
					{ sql: '/*!40101 SET NAMES utf8mb4 */', data: { affectedRows: 0 } },
					{ sql: 'SELECT id, name FROM output_rows ORDER BY id', data: rows },
				],
			},
		],
		[
			// Known label issue: the split does not skip the ; in double quotes
			'a separator inside double quotes',
			'SELECT "a;b" AS v',
			{ json: [{ v: 'a;b' }], detailed: [{ sql: 'SELECT "a', data: [{ v: 'a;b' }] }] },
		],
	];

	describe.each(['independently', 'transaction'])('in %s mode', (queryBatching) => {
		describe.each([2.3, 2.5])('at typeVersion %s', (typeVersion) => {
			describe.each([false, true])('with Detailed Output %s', (detailedOutput) => {
				test.each(cases)('returns the output of %s', async (_label, query, expected) => {
					const output = (await run(query, { queryBatching, detailedOutput }, typeVersion))[0];

					expect(output.map((item) => item.pairedItem)).toEqual(output.map(() => ({ item: 0 })));
					expect(output.map((item) => project(item.json))).toEqual(
						detailedOutput ? expected.detailed : expected.json,
					);
				});
			});

			// The server reads the query text as it is, as in single mode
			test('returns a syntax error item for an empty statement', async () => {
				const output = await run(
					'SELECT 1 AS a;; SELECT 2 AS b',
					{ queryBatching },
					typeVersion,
					true,
				);

				expect(output[0]).toHaveLength(1);
				expect(output[0][0].json.message).toContain('You have an error in your SQL syntax');
			});
		});
	});

	test.each(['single', 'independently', 'transaction'])(
		'returns the rows of a SELECT with a separator in a value at typeVersion 2.3 in %s mode',
		async (queryBatching) => {
			const output = await run(
				'SELECT $1 AS v, id FROM output_rows ORDER BY id',
				{ queryBatching, queryReplacement: ['a;b'] },
				2.3,
			);

			expect(output[0].map((item) => item.json)).toEqual([
				{ v: 'a;b', id: 1 },
				{ v: 'a;b', id: 2 },
				{ v: 'a;b', id: 3 },
			]);
		},
	);
});
