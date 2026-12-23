import get from 'lodash/get';
import { describe, test, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createServiceStack, type N8NStack } from 'n8n-containers';
import { constructExecutionMetaData } from 'n8n-core';
import type { IDataObject, IExecuteFunctions, INode, INodeExecutionData } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { router } from '../../v2/actions/router';
import type { MysqlNodeCredentials } from '../../v2/helpers/interfaces';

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
	{
		typeVersion = 2.5,
		itemParams = [{}],
	}: { typeVersion?: number; itemParams?: IDataObject[] } = {},
): IExecuteFunctions {
	return {
		getNodeParameter: (name: string, i: number, fallback?: unknown) =>
			get(itemParams[i], name) ?? get(params, name) ?? fallback,
		getNode: () => ({ ...node, typeVersion }),
		getInputData: () => itemParams.map(() => ({ json: {} })),
		continueOnFail: () => continueOnFail,
		getCredentials: async () => creds,
		addExecutionHints: () => {},
		helpers: {
			constructExecutionMetaData,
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
			itemParams,
			typeVersion = 2.5,
			continueOnFail = false,
		}: { itemParams?: IDataObject[]; typeVersion?: number; continueOnFail?: boolean } = {},
	) =>
		await router.call(
			mockExecuteFunctions({ resource: 'database', ...params }, credentials, continueOnFail, {
				itemParams,
				typeVersion,
			}),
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

		describe.each([2.3, 2.5])('at typeVersion %s', (typeVersion) => {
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
				{ typeVersion },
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
