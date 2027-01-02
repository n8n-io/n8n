import mysql2 from 'mysql2/promise';
import type { IDataObject, INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { createMockExecuteFunction } from '@test/nodes/Helpers';

import type { Mysql2Pool, QueryRunner } from '../../v2/helpers/interfaces';
import { BATCH_MODE } from '../../v2/helpers/interfaces';
import { configureQueryRunner } from '../../v2/helpers/utils';

const mySqlMockNode: INode = {
	id: '1',
	name: 'MySQL node',
	typeVersion: 2,
	type: 'n8n-nodes-base.mySql',
	position: [60, 760],
	parameters: {
		operation: 'select',
	},
};

// Formats as the node's pool does, with mode-independent escaping
const formatPool = mysql2.createPool({ noBackslashEscapes: true });

const QUOTE = "'";
const BACKSLASH = '\\';
const QUOTE_AFTER_BACKSLASH_MESSAGE = 'Query text has a quote that follows a backslash';
const DEL = '\x7f';
// mysql2 gives the column list of a result set as an array, and undefined for a result without rows
const COLUMNS = [{ name: 'id' }];

const fakeConnection = {
	format(query: string, values: any[]) {
		return formatPool.format(query, values);
	},
	query: vi.fn(async () => [{}]),
	release: vi.fn(),
	beginTransaction: vi.fn(),
	commit: vi.fn(),
	rollback: vi.fn(),
};

const createFakePool = (connection: IDataObject) => {
	return {
		getConnection() {
			return connection;
		},
		query: vi.fn(async () => [{}]),
	} as unknown as Mysql2Pool;
};

describe('Test MySql V2, runQueries', () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	afterAll(async () => {
		await formatPool.end();
	});

	describe('in single query batch mode', () => {
		it('should set paired items correctly', async () => {
			const nodeOptions = { queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2 };
			const pool = createFakePool(fakeConnection);
			const mockExecuteFns = createMockExecuteFunction({}, mySqlMockNode);

			// @ts-expect-error
			pool.query = vi.fn(async () => [
				[[{ finishedAt: '2023-12-30' }], [{ finishedAt: '2023-12-31' }]],
				[COLUMNS, COLUMNS],
			]);

			const result = await configureQueryRunner.call(
				mockExecuteFns,
				nodeOptions,
				pool,
			)([
				{ query: 'SELECT finishedAt FROM my_table WHERE id = ?', values: [123] },
				{ query: 'SELECT finishedAt FROM my_table WHERE id = ?', values: [456] },
			]);

			expect(result).toEqual([
				{
					json: { finishedAt: '2023-12-30' },
					pairedItem: { item: 0 },
				},
				{
					json: { finishedAt: '2023-12-31' },
					pairedItem: { item: 1 },
				},
			]);
		});

		it.each([
			['blank', '   '],
			['only a comment', '-- skip'],
		])('pairs the rows with the next item when an item query is %s', async (_label, query) => {
			const pool = createFakePool(fakeConnection);
			// @ts-expect-error
			pool.query = vi.fn(async () => [[{ a: 'y' }], COLUMNS]);

			const result = await configureQueryRunner.call(
				createMockExecuteFunction({}, mySqlMockNode),
				{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.5 },
				pool,
			)([
				{ query, values: ['x'], itemIndex: 0 },
				{ query: 'SELECT ? AS a', values: ['y'], itemIndex: 1 },
			]);

			expect(result).toEqual([{ json: { a: 'y' }, pairedItem: { item: 1 } }]);
		});

		it('pairs the rows of the items around a blank item', async () => {
			const pool = createFakePool(fakeConnection);
			// @ts-expect-error
			pool.query = vi.fn(async () => [
				[[{ a: 'x' }], [{ a: 'z' }]],
				[COLUMNS, COLUMNS],
			]);

			const result = await configureQueryRunner.call(
				createMockExecuteFunction({}, mySqlMockNode),
				{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.5 },
				pool,
			)([
				{ query: 'SELECT ? AS a', values: ['x'], itemIndex: 0 },
				{ query: '', values: [], itemIndex: 1 },
				{ query: 'SELECT ? AS a', values: ['z'], itemIndex: 2 },
			]);

			expect(result).toEqual([
				{ json: { a: 'x' }, pairedItem: { item: 0 } },
				{ json: { a: 'z' }, pairedItem: { item: 2 } },
			]);
		});
	});

	// mysql2 uses a file stream only when it gets one in an options object, as Insert does for LOAD DATA
	it.each([BATCH_MODE.SINGLE, BATCH_MODE.INDEPENDENTLY])(
		'should send the query as a string in %s mode',
		async (queryBatching) => {
			const pool = createFakePool(fakeConnection);
			const mockExecuteFns = createMockExecuteFunction({}, mySqlMockNode);

			await configureQueryRunner.call(
				mockExecuteFns,
				{ queryBatching, nodeVersion: 2.5 },
				pool,
			)([{ query: 'SELECT 1', values: [] }]);

			const calls: unknown[][] = [
				...vi.mocked(pool.query).mock.calls,
				...fakeConnection.query.mock.calls,
			];
			expect(calls).toEqual([['SELECT 1']]);
		},
	);

	it('should execute in "Single" mode, should return success true', async () => {
		const nodeOptions: IDataObject = { queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2 };

		const pool = createFakePool(fakeConnection);
		const fakeExecuteFunction = createMockExecuteFunction({}, mySqlMockNode);

		const runQueries: QueryRunner = configureQueryRunner.call(
			fakeExecuteFunction,
			nodeOptions,
			pool,
		);

		const poolGetConnectionSpy = vi.spyOn(pool, 'getConnection');
		const poolQuerySpy = vi.spyOn(pool, 'query');
		const connectionReleaseSpy = vi.spyOn(fakeConnection, 'release');
		const connectionFormatSpy = vi.spyOn(fakeConnection, 'format');

		const result = await runQueries([
			{ query: 'SELECT * FROM my_table WHERE id = ?', values: [55] },
		]);

		expect(result).toBeDefined();
		expect(result).toHaveLength(1);
		expect(result).toEqual([{ json: { success: true }, pairedItem: [{ item: 0 }] }]);

		expect(poolGetConnectionSpy).toBeCalledTimes(1);

		expect(connectionReleaseSpy).toBeCalledTimes(1);

		expect(poolQuerySpy).toBeCalledTimes(1);
		expect(poolQuerySpy).toBeCalledWith('SELECT * FROM my_table WHERE id = 55');

		expect(connectionFormatSpy).toBeCalledTimes(1);
		expect(connectionFormatSpy).toBeCalledWith('SELECT * FROM my_table WHERE id = ?', [55]);
	});

	it('should execute in "independently" mode, should return success true', async () => {
		const nodeOptions: IDataObject = { queryBatching: BATCH_MODE.INDEPENDENTLY, nodeVersion: 2 };

		const pool = createFakePool(fakeConnection);

		const fakeExecuteFunction = createMockExecuteFunction({}, mySqlMockNode);

		const runQueries: QueryRunner = configureQueryRunner.call(
			fakeExecuteFunction,
			nodeOptions,
			pool,
		);

		const poolGetConnectionSpy = vi.spyOn(pool, 'getConnection');

		const connectionReleaseSpy = vi.spyOn(fakeConnection, 'release');
		const connectionFormatSpy = vi.spyOn(fakeConnection, 'format');
		const connectionQuerySpy = vi.spyOn(fakeConnection, 'query');
		// Two SELECTs that find no rows, sent as one batch
		connectionQuerySpy.mockResolvedValueOnce([
			[[], []],
			[COLUMNS, COLUMNS],
		]);

		const result = await runQueries([
			{
				query: 'SELECT * FROM my_table WHERE id = ?; SELECT * FROM my_table WHERE id = ?',
				values: [55, 42],
			},
		]);

		expect(result).toBeDefined();
		expect(result).toHaveLength(1);
		expect(result).toEqual([{ json: { success: true }, pairedItem: { item: 0 } }]);

		expect(poolGetConnectionSpy).toBeCalledTimes(1);

		expect(connectionQuerySpy).toBeCalledTimes(1);
		expect(connectionQuerySpy).toBeCalledWith(
			'SELECT * FROM my_table WHERE id = 55; SELECT * FROM my_table WHERE id = 42',
		);

		expect(connectionFormatSpy).toBeCalledTimes(1);
		expect(connectionFormatSpy).toBeCalledWith(
			'SELECT * FROM my_table WHERE id = ?; SELECT * FROM my_table WHERE id = ?',
			[55, 42],
		);

		expect(connectionReleaseSpy).toBeCalledTimes(1);
	});

	it('should execute in "transaction" mode, should return success true', async () => {
		const nodeOptions: IDataObject = { queryBatching: BATCH_MODE.TRANSACTION, nodeVersion: 2 };

		const pool = createFakePool(fakeConnection);

		const fakeExecuteFunction = createMockExecuteFunction({}, mySqlMockNode);

		const runQueries: QueryRunner = configureQueryRunner.call(
			fakeExecuteFunction,
			nodeOptions,
			pool,
		);

		const poolGetConnectionSpy = vi.spyOn(pool, 'getConnection');

		const connectionReleaseSpy = vi.spyOn(fakeConnection, 'release');
		const connectionFormatSpy = vi.spyOn(fakeConnection, 'format');
		const connectionQuerySpy = vi.spyOn(fakeConnection, 'query');
		// Two SELECTs that find no rows, sent as one batch
		connectionQuerySpy.mockResolvedValueOnce([
			[[], []],
			[COLUMNS, COLUMNS],
		]);
		const connectionBeginTransactionSpy = vi.spyOn(fakeConnection, 'beginTransaction');
		const connectionCommitSpy = vi.spyOn(fakeConnection, 'commit');

		const result = await runQueries([
			{
				query: 'SELECT * FROM my_table WHERE id = ?; SELECT * FROM my_table WHERE id = ?',
				values: [55, 42],
			},
		]);

		expect(result).toBeDefined();
		expect(result).toHaveLength(1);
		expect(result).toEqual([{ json: { success: true }, pairedItem: { item: 0 } }]);

		expect(poolGetConnectionSpy).toBeCalledTimes(1);

		expect(connectionBeginTransactionSpy).toBeCalledTimes(1);

		expect(connectionQuerySpy).toBeCalledTimes(1);
		expect(connectionQuerySpy).toBeCalledWith(
			'SELECT * FROM my_table WHERE id = 55; SELECT * FROM my_table WHERE id = 42',
		);

		expect(connectionFormatSpy).toBeCalledTimes(1);
		expect(connectionFormatSpy).toBeCalledWith(
			'SELECT * FROM my_table WHERE id = ?; SELECT * FROM my_table WHERE id = ?',
			[55, 42],
		);

		expect(connectionCommitSpy).toBeCalledTimes(1);

		expect(connectionReleaseSpy).toBeCalledTimes(1);
	});

	it('should return error item with continueOnFail = true for connection error', async () => {
		const nodeOptions: IDataObject = { queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2 };
		const pool = createFakePool(fakeConnection);
		pool.getConnection = vi.fn(() => {
			throw new Error('ECONNREFUSED');
		});
		const fakeExecuteFunction = createMockExecuteFunction({}, mySqlMockNode);
		fakeExecuteFunction.continueOnFail = () => true;

		const result = await configureQueryRunner.call(
			fakeExecuteFunction,
			nodeOptions,
			pool,
		)([{ query: 'SELECT * FROM my_table WHERE id = ?', values: [55] }]);

		expect(result).toEqual([{ json: expect.objectContaining({ message: 'Connection refused' }) }]);
	});

	it('should throw error when continueOnFail = false for connection error', async () => {
		const nodeOptions: IDataObject = { queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2 };
		const pool = createFakePool(fakeConnection);
		pool.getConnection = vi.fn(() => {
			throw new Error('ECONNREFUSED');
		});
		const fakeExecuteFunction = createMockExecuteFunction({}, mySqlMockNode);
		fakeExecuteFunction.continueOnFail = () => false;

		await expect(
			configureQueryRunner.call(
				fakeExecuteFunction,
				nodeOptions,
				pool,
			)([{ query: 'SELECT * FROM my_table WHERE id = ?', values: [55] }]),
		).rejects.toThrow('Connection refused');
	});

	describe('query text with a quote after a backslash and values', () => {
		// The SQL modes read this text differently, so it cannot be formatted with values
		const unreadableQuery = `SELECT ?, 'a${BACKSLASH}${QUOTE}b'`;
		const queries = [
			{ query: 'SELECT ?', values: [1], itemIndex: 0 },
			{ query: unreadableQuery, values: [2], itemIndex: 3 },
		];

		it('returns an error item for the item in single mode', async () => {
			const pool = createFakePool(fakeConnection);
			const fakeExecuteFunction = createMockExecuteFunction({}, mySqlMockNode, true);

			const result = await configureQueryRunner.call(
				fakeExecuteFunction,
				{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.5 },
				pool,
			)(queries);

			expect(result).toHaveLength(1);
			expect(result[0].json.message).toBe(QUOTE_AFTER_BACKSLASH_MESSAGE);
			expect(result[0].json.error).toMatchObject({ context: { itemIndex: 3 } });
			expect(pool.query).not.toHaveBeenCalled();
			expect(fakeConnection.release).toHaveBeenCalledTimes(1);
		});

		it('throws a node error for the item in single mode', async () => {
			const pool = createFakePool(fakeConnection);
			const fakeExecuteFunction = createMockExecuteFunction({}, mySqlMockNode);

			const run = configureQueryRunner.call(
				fakeExecuteFunction,
				{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.5 },
				pool,
			)(queries);

			await expect(run).rejects.toThrow(NodeOperationError);
			await expect(run).rejects.toMatchObject({
				message: QUOTE_AFTER_BACKSLASH_MESSAGE,
				description: expect.stringContaining("''"),
				context: { itemIndex: 3 },
			});
			expect(pool.query).not.toHaveBeenCalled();
			expect(fakeConnection.release).toHaveBeenCalledTimes(1);
		});

		it('returns an error item for the item in independent mode', async () => {
			const pool = createFakePool(fakeConnection);
			const fakeExecuteFunction = createMockExecuteFunction({}, mySqlMockNode, true);
			fakeConnection.query.mockResolvedValueOnce([[{ 1: 1 }]]);

			const result = await configureQueryRunner.call(
				fakeExecuteFunction,
				{ queryBatching: BATCH_MODE.INDEPENDENTLY, nodeVersion: 2.5 },
				pool,
			)(queries);

			expect(result).toHaveLength(2);
			expect(result[0]).toEqual({ json: { 1: 1 }, pairedItem: { item: 0 } });
			expect(result[1].json.message).toBe(QUOTE_AFTER_BACKSLASH_MESSAGE);
			expect(result[1].pairedItem).toEqual({ item: 3 });
			expect(result[1].error?.description).toBe(
				'Write a quote inside quoted text as \'\' (two single quotes), or "" inside double quotes, or pass the text as a query parameter.',
			);
			expect(fakeConnection.query).toHaveBeenCalledTimes(1);
		});

		it('returns an error item for a backslash before a double quote', async () => {
			const pool = createFakePool(fakeConnection);

			const result = await configureQueryRunner.call(
				createMockExecuteFunction({}, mySqlMockNode, true),
				{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.5 },
				pool,
			)([{ query: `SELECT ?, "a${BACKSLASH}"b"`, values: [1] }]);

			expect(result[0].json.message).toBe(QUOTE_AFTER_BACKSLASH_MESSAGE);
			expect(pool.query).not.toHaveBeenCalled();
		});

		// The checks apply at every typeVersion
		describe.each([2, 2.3, 2.5, 2.7])('at typeVersion %s', (nodeVersion) => {
			it.each([
				['two backslashes before a quote', `SELECT ? AS a, 'a${BACKSLASH}${BACKSLASH}' AS b`],
				['a backslash before another character', `SELECT ? AS a, 'C:${BACKSLASH}temp' AS b`],
				['a doubled quote', `SELECT ? AS a, 'it${QUOTE}${QUOTE}s' AS b`],
				[
					'an escaped wildcard',
					`SELECT id FROM notes WHERE name LIKE '%${BACKSLASH}_%' AND id = ?`,
				],
				[
					'a backslash before a quote in a line comment',
					`SELECT ? AS a -- it${BACKSLASH}${QUOTE}s`,
				],
				['a backslash before a quote in an identifier', `SELECT ? AS \`a${BACKSLASH}${QUOTE}b\``],
				['a line comment marker followed by a tab', 'SELECT ? AS a --\tnote'],
			])('sends text with %s', async (_label, query) => {
				const pool = createFakePool(fakeConnection);

				await configureQueryRunner.call(
					createMockExecuteFunction({}, mySqlMockNode),
					{ queryBatching: BATCH_MODE.SINGLE, nodeVersion },
					pool,
				)([{ query, values: [1] }]);

				expect(pool.query).toHaveBeenCalledWith(query.replace('?', '1'));
			});
		});

		it('keeps the text without values as it is', async () => {
			const pool = createFakePool(fakeConnection);
			const fakeExecuteFunction = createMockExecuteFunction({}, mySqlMockNode);
			const query = `SELECT 'a${BACKSLASH}${QUOTE}b'`;

			await configureQueryRunner.call(
				fakeExecuteFunction,
				{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.5 },
				pool,
			)([{ query, values: [] }]);

			expect(pool.query).toHaveBeenCalledWith(query);
		});
	});

	it('joins single-mode queries so a trailing line comment ends before the next query', async () => {
		const pool = createFakePool(fakeConnection);
		const fakeExecuteFunction = createMockExecuteFunction({}, mySqlMockNode);

		await configureQueryRunner.call(
			fakeExecuteFunction,
			{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.5 },
			pool,
		)([
			{ query: 'SELECT ? -- first item', values: [1] },
			{ query: 'SELECT ?', values: ['\n;\nSELECT 3'] },
		]);

		expect(pool.query).toHaveBeenCalledWith("SELECT 1 -- first item\n;\nSELECT '\n;\nSELECT 3'");
	});

	it.each([
		['a separator', 'SELECT ? AS a;', 'SELECT 1 AS a;\nSELECT 2 AS a;'],
		[
			'a separator and a line comment',
			'SELECT ? AS a; -- note',
			'SELECT 1 AS a; -- note\nSELECT 2 AS a; -- note',
		],
		[
			'a separator and a commented-out query',
			'SELECT ? AS a;\n-- SELECT 9',
			'SELECT 1 AS a;\n-- SELECT 9\nSELECT 2 AS a;\n-- SELECT 9',
		],
	])(
		'joins single-mode queries that end with %s without an empty statement',
		async (_label, query, expected) => {
			const pool = createFakePool(fakeConnection);

			await configureQueryRunner.call(
				createMockExecuteFunction({}, mySqlMockNode),
				{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.5 },
				pool,
			)([
				{ query, values: [1] },
				{ query, values: [2] },
			]);

			expect(pool.query).toHaveBeenCalledWith(expected);
		},
	);

	it('joins a single-mode query that is only a comment without an empty statement', async () => {
		const pool = createFakePool(fakeConnection);

		await configureQueryRunner.call(
			createMockExecuteFunction({}, mySqlMockNode),
			{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.5 },
			pool,
		)([
			{ query: '-- nothing', values: [] },
			{ query: 'SELECT ?', values: [2] },
		]);

		expect(pool.query).toHaveBeenCalledWith('-- nothing\nSELECT 2');
	});

	describe('single-mode query text that is not closed at its end', () => {
		const message = 'Query text has a quote or a comment that is not closed';
		const runSingle = (
			queries: Array<{ query: string; values: number[]; itemIndex?: number }>,
			continueOnFail = true,
		) => {
			const pool = createFakePool(fakeConnection);
			const run = configureQueryRunner.call(
				createMockExecuteFunction({}, mySqlMockNode, continueOnFail),
				{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.5 },
				pool,
			);
			return { pool, result: run(queries) };
		};

		it.each([
			[
				'a quote that is open when a backslash is a plain character',
				`SELECT 'a${BACKSLASH}' AS b, ${QUOTE}c`,
			],
			['a quote after a backslash', `SELECT 'it${BACKSLASH}${QUOTE}s'`],
		])('returns an error item for text without values with %s', async (_label, query) => {
			const { pool, result } = runSingle([
				{ query, values: [], itemIndex: 0 },
				{ query: 'SELECT ?', values: [2], itemIndex: 1 },
			]);

			const output = await result;
			expect(output[0].json.message).toBe(QUOTE_AFTER_BACKSLASH_MESSAGE);
			expect(output[0].json.error).toMatchObject({ context: { itemIndex: 0 } });
			expect(pool.query).not.toHaveBeenCalled();
		});

		it('throws a node error for the item', async () => {
			const { pool, result } = runSingle(
				[
					{ query: 'SELECT ?', values: [1], itemIndex: 0 },
					{ query: 'SELECT ? AS b /* note', values: [2], itemIndex: 4 },
				],
				false,
			);

			await expect(result).rejects.toThrow(NodeOperationError);
			await expect(result).rejects.toMatchObject({ message, context: { itemIndex: 4 } });
			expect(pool.query).not.toHaveBeenCalled();
		});

		it.each([
			['a block comment', 'SELECT ? AS b /* note'],
			['quoted text', `SELECT ? AS b, ${QUOTE}note`],
			['an executable comment', 'SELECT ? AS b /*!40101 , 1'],
			['quoted text in a closed executable comment', `SELECT ? AS b /*!40101 , ${QUOTE}note */`],
			[
				'quoted text in a closed MariaDB executable comment',
				`SELECT ? AS b /*M! , ${QUOTE}note */`,
			],
			['quoted text in a closed optimizer hint', `SELECT ? AS b /*+ ${QUOTE}note */`],
			[
				'quoted text in an executable comment around a block comment',
				`SELECT ? AS b /*! /* c */ , ${QUOTE}note */`,
			],
			[
				'quoted text after a line comment that starts with a control character',
				`SELECT ? AS b --\x01 ${QUOTE}\n, ${QUOTE}note`,
			],
			[
				'quoted text after a closed executable comment with a version',
				`SELECT ? AS b /*!99999 ${QUOTE}*/${QUOTE} */`,
			],
			[
				'quoted text after a closed MariaDB executable comment',
				`SELECT ? AS b /*M! ${QUOTE}*/${QUOTE} */`,
			],
			['quoted text after a closed optimizer hint', `SELECT ? AS b /*+ ${QUOTE}*/${QUOTE} */`],
			[
				'quoted text in an executable comment after another one',
				`SELECT ? AS b /*!99999 ${QUOTE}*/ , 1 /*!40101 ${QUOTE} */`,
			],
			[
				'quoted text after an executable comment that ends in a line comment',
				`SELECT ? AS b /*!99999 -- */ , ${QUOTE}\n*/`,
			],
			[
				'quoted text after an executable comment that ends in a hash comment',
				`SELECT ? AS b /*!99999 #*/ , ${QUOTE}\n*/`,
			],
			[
				'quoted text after a MariaDB executable comment that ends in a line comment',
				`SELECT ? AS b /*M! -- */ , ${QUOTE}\n*/`,
			],
			[
				'quoted text after an optimizer hint that ends in a line comment',
				`SELECT ? AS b /*+ -- */ , ${QUOTE}\n*/`,
			],
			...['/*!99999 ', '/*!4 ', '/*M! ', '/*+ '].map((marker) => [
				`quoted text after an executable comment ${marker}that follows its marker in quoted text`,
				`SELECT ? AS b, ${QUOTE}${marker}${QUOTE} AS a ${marker}${QUOTE}*/ , ${QUOTE}*/`,
			]),
		])('returns an error item for %s without a query', async (_label, query) => {
			const { pool, result } = runSingle([
				{ query: 'SELECT ?', values: [1], itemIndex: 0 },
				{ query, values: [2], itemIndex: 4 },
			]);

			const output = await result;
			expect(output).toHaveLength(1);
			expect(output[0].json.message).toBe(message);
			expect(output[0].json.error).toMatchObject({ context: { itemIndex: 4 } });
			expect(pool.query).not.toHaveBeenCalled();
		});

		it.each([
			['closed quoted text with a doubled quote', `SELECT ? AS b, 'it${QUOTE}${QUOTE}s'`],
			['a quote inside double quotes', `SELECT ? AS b, "it${QUOTE}s"`],
			['a closed executable comment', 'SELECT ? AS b /*!40101 , 1 */'],
			[
				'closed quoted text in a closed executable comment',
				`SELECT ? AS b /*!40101 , ${QUOTE}note${QUOTE} */`,
			],
			['a closed optimizer hint', 'SELECT /*+ NO_INDEX(notes) */ ? AS b'],
			[
				'an executable comment with a line comment that ends before the comment',
				'SELECT ? AS b /*!40101 , 1 # note\n*/',
			],
			['a quote in a closed block comment', `SELECT ? AS b /* it${QUOTE}s */`],
			['a line comment with a quote', `SELECT ? AS b -- it${QUOTE}s`],
			['a line comment with a quote after a control character', `SELECT ? AS b --\x01it${QUOTE}s`],
			['a hash comment with a quote', `SELECT ? AS b # it${QUOTE}s`],
			['a separator in a line comment', 'SELECT ? AS b -- a;'],
		])('sends %s with a separator after each query', async (_label, query) => {
			const { pool, result } = runSingle([
				{ query, values: [1] },
				{ query, values: [2] },
			]);

			await result;
			expect(pool.query).toHaveBeenCalledWith(
				`${query.replace('?', '1')}\n;\n${query.replace('?', '2')}`,
			);
		});

		it.each([
			['one query with values', [{ query: 'SELECT ? /* note', values: [1] }], 'SELECT 1 /* note'],
			[
				'several queries without values',
				[
					{ query: 'SELECT 1 /* note', values: [] },
					{ query: 'SELECT 2', values: [] },
				],
				'SELECT 1 /* note\n;\nSELECT 2',
			],
		])('sends %s as it is', async (_label, queries, expected) => {
			const { pool, result } = runSingle(queries);

			await result;
			expect(pool.query).toHaveBeenCalledWith(expected);
		});
	});

	it('returns the rows of one SELECT with a separator in a value in single mode at typeVersion 2.3', async () => {
		const pool = createFakePool(fakeConnection);
		vi.mocked(pool.query).mockResolvedValueOnce([[{ v: 'a;b' }], [{ name: 'v' }]] as never);

		const result = await configureQueryRunner.call(
			createMockExecuteFunction({}, mySqlMockNode),
			{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.3 },
			pool,
		)([{ query: 'SELECT ? AS v', values: ['a;b'] }]);

		expect(result).toEqual([{ json: { v: 'a;b' }, pairedItem: { item: 0 } }]);
	});

	it('returns the rows of each query in single mode when each ends in a comment with a quote', async () => {
		const pool = createFakePool(fakeConnection);
		vi.mocked(pool.query).mockResolvedValueOnce([
			[[{ a: 1 }], [{ a: 2 }]],
			[COLUMNS, COLUMNS],
		] as never);

		const result = await configureQueryRunner.call(
			createMockExecuteFunction({}, mySqlMockNode),
			{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.5 },
			pool,
		)([
			{ query: "SELECT 1 AS a -- it's 1", values: [], itemIndex: 0 },
			{ query: "SELECT 2 AS a -- it's 2", values: [], itemIndex: 1 },
		]);

		expect(pool.query).toHaveBeenCalledWith("SELECT 1 AS a -- it's 1\n;\nSELECT 2 AS a -- it's 2");
		expect(result).toEqual([
			{ json: { a: 1 }, pairedItem: { item: 0 } },
			{ json: { a: 2 }, pairedItem: { item: 1 } },
		]);
	});

	it('gives a single-mode query error after formatting to the whole batch at item index 0', async () => {
		const pool = createFakePool(fakeConnection);
		vi.mocked(pool.query).mockRejectedValueOnce(
			new Error(
				"You have an error in your SQL syntax; check the manual that corresponds to your MySQL server version for the right syntax to use near 'FORM notes' at line 1",
			),
		);

		const run = configureQueryRunner.call(
			createMockExecuteFunction({}, mySqlMockNode),
			{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.5 },
			pool,
		)([
			{ query: 'SELECT * FORM notes', values: [], itemIndex: 0 },
			{ query: 'SELECT 2', values: [], itemIndex: 1 },
		]);

		await expect(run).rejects.toMatchObject({
			message: "You have an error in your SQL syntax on line 1 near 'FORM notes'",
			context: { itemIndex: 0 },
		});
	});

	it('gives a single-mode syntax error the line of the query before the join', async () => {
		const pool = createFakePool(fakeConnection);
		vi.mocked(pool.query).mockRejectedValueOnce(
			new Error(
				"You have an error in your SQL syntax; check the manual that corresponds to your MySQL server version for the right syntax to use near 'notes\n;\nSELECT 2 AS b' at line 1",
			),
		);

		const run = configureQueryRunner.call(
			createMockExecuteFunction({}, mySqlMockNode),
			{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.5 },
			pool,
		)([
			{ query: 'SELECT a FRM notes', values: [], itemIndex: 0 },
			{ query: 'SELECT 2 AS b', values: [], itemIndex: 1 },
		]);

		await expect(run).rejects.toMatchObject({
			message: "You have an error in your SQL syntax on line 1 near 'notes'",
		});
	});

	describe.each([
		['DEL', DEL],
		['a no-break space', '\u00a0'],
		['a letter that is not ASCII', '\u00e9'],
	])('query text with a line comment marker followed by %s and values', (_label, character) => {
		const message = 'Query text has a comment marker that the value formatter cannot read';
		const queries = [
			{ query: 'SELECT ?', values: [1], itemIndex: 0 },
			{ query: `SELECT ? --${character} note`, values: [2], itemIndex: 3 },
		];

		it('returns an error item in single mode without a query', async () => {
			const pool = createFakePool(fakeConnection);

			const result = await configureQueryRunner.call(
				createMockExecuteFunction({}, mySqlMockNode, true),
				{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.5 },
				pool,
			)(queries);

			expect(result).toHaveLength(1);
			expect(result[0].json.message).toBe(message);
			expect(result[0].json.error).toMatchObject({
				description: 'Put a space after -- in a comment.',
				context: { itemIndex: 3 },
			});
			expect(pool.query).not.toHaveBeenCalled();
		});

		it('returns an error item for the item in independent mode without a query', async () => {
			const result = await configureQueryRunner.call(
				createMockExecuteFunction({}, mySqlMockNode, true),
				{ queryBatching: BATCH_MODE.INDEPENDENTLY, nodeVersion: 2.5 },
				createFakePool(fakeConnection),
			)([queries[1]]);

			expect(result).toHaveLength(1);
			expect(result[0].json.message).toBe(message);
			expect(result[0].error?.description).toBe('Put a space after -- in a comment.');
			expect(result[0].pairedItem).toEqual({ item: 3 });
			expect(fakeConnection.query).not.toHaveBeenCalled();
		});

		it('returns an error item for a query without values that single mode joins with values', async () => {
			const pool = createFakePool(fakeConnection);

			const result = await configureQueryRunner.call(
				createMockExecuteFunction({}, mySqlMockNode, true),
				{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.5 },
				pool,
			)([
				{ query: `SELECT 1 --${character} note`, values: [], itemIndex: 2 },
				{ query: 'SELECT ?', values: [1], itemIndex: 3 },
			]);

			expect(result).toHaveLength(1);
			expect(result[0].json.message).toBe(message);
			expect(result[0].json.error).toMatchObject({ context: { itemIndex: 2 } });
			expect(pool.query).not.toHaveBeenCalled();
		});

		it.each([
			['quoted text', `SELECT ${QUOTE}a--${character}${QUOTE} AS a, ? AS b`],
			['a block comment', `SELECT ? AS b /* a--${character} */`],
			['a line comment', `SELECT ? AS b -- a--${character} b`],
		])('sends the marker in %s', async (_label, query) => {
			const pool = createFakePool(fakeConnection);

			await configureQueryRunner.call(
				createMockExecuteFunction({}, mySqlMockNode),
				{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.5 },
				pool,
			)([
				{ query, values: [1] },
				{ query, values: [2] },
			]);

			expect(pool.query).toHaveBeenCalledWith(
				`${query.replace('?', '1')}\n;\n${query.replace('?', '2')}`,
			);
		});

		it('keeps the text without values as it is', async () => {
			const pool = createFakePool(fakeConnection);
			const query = `SELECT 1 --${character} note`;

			await configureQueryRunner.call(
				createMockExecuteFunction({}, mySqlMockNode),
				{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.5 },
				pool,
			)([{ query, values: [] }]);

			expect(pool.query).toHaveBeenCalledWith(query);
		});
	});

	it.each([
		['a space', ' '],
		['a tab', '\t'],
		['another control character', '\x01'],
	])('sends a line comment marker followed by %s', async (_label, character) => {
		const pool = createFakePool(fakeConnection);
		const query = `SELECT ? AS a --${character}note`;

		await configureQueryRunner.call(
			createMockExecuteFunction({}, mySqlMockNode),
			{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.5 },
			pool,
		)([{ query, values: [1] }]);

		expect(pool.query).toHaveBeenCalledWith(query.replace('?', '1'));
	});

	describe('query text that changes the client character set', () => {
		const message = 'Query text changes the client character set';

		describe.each([BATCH_MODE.SINGLE, BATCH_MODE.INDEPENDENTLY, BATCH_MODE.TRANSACTION])(
			'in %s mode',
			(mode) => {
				it.each([
					'SET NAMES latin1; INSERT INTO notes (val) VALUES (?)',
					"SET NAMES 'gbk'; SELECT ?",
					'set names gbk;\nselect ?',
					'/*!40101 SET NAMES gbk */; SELECT ?',
					'/*M!100100 SET NAMES gbk */; SELECT ?',
					'SET CHARACTER SET sjis; SELECT ?',
					'SET CHARSET big5; SELECT ?',
					'SET @@session.character_set_client = gbk; SELECT ?',
					"SET @a = 1, character_set_client = 'cp932'; SELECT ?",
					'SET NAMES utf8mb4, character_set_client = gbk; SELECT ?',
					'SET NAMES DEFAULT; SELECT ?',
					'SET character_set_client = 28; SELECT ?',
					'SET NAMES (latin1); SELECT ?',
					"SET character_set_client = (SELECT 'gbk'); SELECT ?",
					// A list item after the first
					'SET @a = 1, CHARACTER SET gbk; SELECT ?',
					'SET @a = 1, CHARSET gbk; SELECT ?',
					'SET NAMES utf8mb4, CHARACTER SET gbk; SELECT ?',
					"SET @cs = CONCAT('it\\'s', CHARSET(@y)), NAMES gbk; SELECT ?",
					// No space before a quoted name
					"SET NAMES'gbk'; SELECT ?",
					'SET NAMES`gbk`; SELECT ?',
					"SET CHARSET'gbk'; SELECT ?",
					"SET CHARACTER SET'gbk'; SELECT ?",
					// Comments between the words
					'SET NAMES/*!*/gbk; SELECT ?',
					'SET NAMES/*! gbk*/; SELECT ?',
					'SET NAMES/*+*/gbk; SELECT ?',
					'SET/**/NAMES/**/gbk; SELECT ?',
					'SET character_set_client/*!=gbk*/; SELECT ?',
					'SET NAMES utf8mb4/*!, character_set_client=gbk*/; SELECT ?',
					'SET @a = 1, NAMES /*!99999 ( */ latin1; SELECT ?',
					// A backticked name
					'SET `character_set_client` = gbk; SELECT ?',
					'SET @@session.`character_set_client` = gbk; SELECT ?',
					// A comment before SET
					'/*!*/ SET NAMES gbk; SELECT ?',
					'/*!40101*/SET NAMES gbk; SELECT ?',
					'/*+ x */ SET NAMES gbk; SELECT ?',
					'SET NAMES /*+ utf8mb4 */ gbk; SELECT ?',
					// A ; in a backticked name does not end the statement
					'SET @`;` = 1, NAMES gbk; SELECT ?',
					// A change as the last statement also applies to the next queries on the connection
					'SELECT ?; SET NAMES gbk',
					"SET session_track_system_variables = ''; SET NAMES gbk",
				])('returns an error item for %j', async (query) => {
					const pool = createFakePool(fakeConnection);

					const result = await configureQueryRunner.call(
						createMockExecuteFunction({}, mySqlMockNode, true),
						{ queryBatching: mode, nodeVersion: 2.5 },
						pool,
					)([{ query, values: [1], itemIndex: 3 }]);

					expect(result).toHaveLength(1);
					expect(result[0].json.message).toBe(message);
					expect(pool.query).not.toHaveBeenCalled();
					expect(fakeConnection.query).not.toHaveBeenCalled();
				});
			},
		);

		it.each([
			'SET NAMES utf8mb4; SELECT 1',
			'SET NAMES utf8; SELECT 1',
			'SET NAMES utf8mb3; SELECT 1',
			'/*!40101 SET NAMES utf8mb4 */; SELECT 1',
			'/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */; SELECT 1',
			"SET NAMES 'UTF8MB4' COLLATE utf8mb4_bin; SELECT 1",
			'SET character_set_client = utf8mb4; SELECT 1',
			"SELECT 'SET NAMES gbk; x'; SELECT 2",
			'-- SET NAMES gbk\nSELECT 1',
			'/* SET NAMES gbk */ SELECT 1',
			'CREATE TABLE notes (val VARCHAR(5) CHARACTER SET latin1); SELECT 1',
			'ALTER TABLE notes CHARACTER SET latin1; SELECT 1',
			'ALTER TABLE notes ENGINE=InnoDB, CHARACTER SET latin1; SELECT 1',
			'CREATE TABLE notes (id INT, names VARCHAR(10) CHARACTER SET utf8mb4); SELECT 1',
			"CREATE TABLE notes (id INT, names SET('a', 'b')); SELECT 1",
			'UPDATE notes SET val = 1 WHERE (id, names) IN ((1, 2)); SELECT 1',
			'UPDATE notes SET val = 1 ORDER BY id, charset; SELECT 1',
			"SELECT CONVERT('a' USING latin1); SELECT 2",
			'SELECT id, names FROM notes; SELECT 1',
			"SET @enc = IF(@flag, CHARSET(@txt), 'none')",
			"SET @cs = CONCAT('x', CHARSET(@y))",
			"SET @cs = CONCAT('it\\'s', CHARSET(@y))",
			"SET @cs = CONCAT('it\\'s', CHARSET (@y))",
			"SET @cs = CONCAT(/*! 'x' */ 'x', CHARSET(@y))",
			"SET @label = (SELECT CONCAT_WS('-', id, names) FROM people LIMIT 1)",
			"SET @label = (SELECT CONCAT(')', `id)` /* ) */, names + 1) FROM people LIMIT 1)",
			'SET @names = 1; SELECT 1',
			'SET @names := 1, @a = 2; SELECT 1',
			'UPDATE notes SET names = 1; SELECT 1',
			'UPDATE notes SET val = 1, names = 2; SELECT 1',
			'INSERT INTO notes (names) VALUES (1) ON DUPLICATE KEY UPDATE names = 2; SELECT 1',
		])('sends %j', async (query) => {
			const pool = createFakePool(fakeConnection);

			await configureQueryRunner.call(
				createMockExecuteFunction({}, mySqlMockNode),
				{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.5 },
				pool,
			)([{ query, values: [] }]);

			expect(pool.query).toHaveBeenCalledWith(query);
		});

		it('returns an error item for the item with the change in single mode', async () => {
			const pool = createFakePool(fakeConnection);

			const result = await configureQueryRunner.call(
				createMockExecuteFunction({}, mySqlMockNode, true),
				{ queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2.5 },
				pool,
			)([
				{ query: 'SELECT ?', values: [1], itemIndex: 0 },
				{ query: 'SET NAMES gbk', values: [], itemIndex: 1 },
			]);

			expect(result[0].json.message).toBe(message);
			expect(result[0].json.error).toMatchObject({ context: { itemIndex: 1 } });
			expect(pool.query).not.toHaveBeenCalled();
		});
	});

	describe.each([BATCH_MODE.INDEPENDENTLY, BATCH_MODE.TRANSACTION])('in %s mode', (mode) => {
		const runner = (continueOnFail = false, nodeVersion = 2.5) =>
			configureQueryRunner.call(
				createMockExecuteFunction({}, mySqlMockNode, continueOnFail),
				{ queryBatching: mode, nodeVersion },
				createFakePool(fakeConnection),
			);

		it("sends each item's query as one batch", async () => {
			// Line comments that hold a quote, and a value that holds a statement separator
			const query =
				"-- the item's note\nINSERT INTO notes (val) VALUES (?);\n-- it's done\nSELECT val FROM notes";

			await runner()([
				{ query, values: ['a;b'], itemIndex: 0 },
				{ query, values: ['c;d'], itemIndex: 1 },
			]);

			expect(fakeConnection.query).toHaveBeenCalledTimes(2);
			expect(fakeConnection.query).toHaveBeenNthCalledWith(
				1,
				"-- the item's note\nINSERT INTO notes (val) VALUES ('a;b');\n-- it's done\nSELECT val FROM notes",
			);
			expect(fakeConnection.query).toHaveBeenNthCalledWith(
				2,
				"-- the item's note\nINSERT INTO notes (val) VALUES ('c;d');\n-- it's done\nSELECT val FROM notes",
			);
		});

		it('returns the rows of a query with several statements', async () => {
			fakeConnection.query.mockResolvedValueOnce([
				[{ affectedRows: 1 }, [{ val: 'a;b' }]],
				[undefined, COLUMNS],
			]);

			const result = await runner()([
				{ query: 'INSERT INTO notes (val) VALUES (?); SELECT val FROM notes', values: ['a;b'] },
			]);

			expect(fakeConnection.query).toHaveBeenCalledTimes(1);
			expect(result).toEqual([{ json: { val: 'a;b' }, pairedItem: { item: 0 } }]);
		});

		it('returns the rows of a query with one statement', async () => {
			fakeConnection.query.mockResolvedValueOnce([[{ id: 1 }, { id: 2 }], COLUMNS]);

			const result = await runner()([{ query: 'SELECT id FROM notes WHERE id > ?', values: [0] }]);

			expect(result).toEqual([
				{ json: { id: 1 }, pairedItem: { item: 0 } },
				{ json: { id: 2 }, pairedItem: { item: 0 } },
			]);
		});

		it.each([
			['a value with a separator at typeVersion 2.3', 'SELECT ? AS v', 2.3],
			['a separator inside double quotes', 'SELECT "a;b" AS v, ? AS w', 2.5],
			['a line comment with a separator before it', '-- note; more\nSELECT ? AS v', 2.5],
		])('returns the rows of one SELECT with %s', async (_label, query, nodeVersion) => {
			fakeConnection.query.mockResolvedValueOnce([[{ v: 'a;b' }, { v: 'c' }], COLUMNS]);

			const result = await runner(false, nodeVersion)([{ query, values: ['a;b'] }]);

			expect(result).toEqual([
				{ json: { v: 'a;b' }, pairedItem: { item: 0 } },
				{ json: { v: 'c' }, pairedItem: { item: 0 } },
			]);
		});

		it('returns the rows of each statement when a comment between them has a quote', async () => {
			fakeConnection.query.mockResolvedValueOnce([
				[[{ id: 1 }], [{ id: 2 }]],
				[COLUMNS, COLUMNS],
			]);

			const result = await runner()([
				{ query: "SELECT ? AS id;\n-- it's the second\nSELECT 2 AS id", values: [1] },
			]);

			expect(result).toEqual([
				{ json: { id: 1 }, pairedItem: { item: 0 } },
				{ json: { id: 2 }, pairedItem: { item: 0 } },
			]);
		});

		it('returns the row of one SELECT with a backslash before a quote at typeVersion 2.3', async () => {
			const row = { p: 'C:\\', q: 'x;y' };
			fakeConnection.query.mockResolvedValueOnce([[row], [{ name: 'p' }, { name: 'q' }]]);

			const result = await runner(
				false,
				2.3,
			)([{ query: "SELECT 'C:\\' AS p, 'x;y' AS q", values: [] }]);

			expect(result).toEqual([{ json: row, pairedItem: { item: 0 } }]);
		});

		it.each([
			['', 'CALL list_notes()'],
			[' with a separator in quoted text', "CALL list_notes('a;b')"],
			[' with a separator in a line comment', 'CALL list_notes() -- a; b'],
		])('keeps the existing output shape of a CALL%s', async (_label, query) => {
			const header = { affectedRows: 0 };
			fakeConnection.query.mockResolvedValueOnce([
				[[{ id: 1 }], header],
				[COLUMNS, undefined],
			]);

			const result = await runner()([{ query, values: [] }]);

			expect(result).toEqual([
				{ json: [{ id: 1 }], pairedItem: { item: 0 } },
				{ json: header, pairedItem: { item: 0 } },
			]);
		});

		it.each([
			['a line comment', 'SELECT ? AS a; -- note', 2.5],
			['a hash comment', 'SELECT ? AS a; # note', 2.5],
			['a block comment', 'SELECT ? AS a; /* note */', 2.5],
			['a commented-out query', 'SELECT ? AS a;\n-- SELECT 2 AS b', 2.5],
			['a line comment at typeVersion 2.3', 'SELECT ? AS a; -- note', 2.3],
		])('returns the rows of a SELECT followed by %s', async (_label, query, nodeVersion) => {
			// The server gives one more result for a comment after the last ;
			fakeConnection.query.mockResolvedValueOnce([
				[[{ a: 1 }], { affectedRows: 0 }],
				[COLUMNS, undefined],
			]);

			const result = await runner(false, nodeVersion)([{ query, values: [1] }]);

			expect(result).toEqual([{ json: { a: 1 }, pairedItem: { item: 0 } }]);
		});

		it('returns success for a statement without rows followed by a comment', async () => {
			fakeConnection.query.mockResolvedValueOnce([
				[{ affectedRows: 1 }, { affectedRows: 0 }],
				[undefined, undefined],
			]);

			const result = await runner()([
				{ query: 'INSERT INTO notes (val) VALUES (?); -- note', values: ['a'] },
			]);

			expect(result).toEqual([{ json: { success: true }, pairedItem: { item: 0 } }]);
		});

		it('sends an executable comment as it is', async () => {
			const query = '/*!40101 SET NAMES utf8mb4 */';
			fakeConnection.query.mockResolvedValueOnce([{ affectedRows: 0 }]);

			const result = await runner()([{ query, values: [] }]);

			expect(fakeConnection.query).toHaveBeenCalledTimes(1);
			expect(fakeConnection.query).toHaveBeenCalledWith(query);
			expect(result).toEqual([{ json: { success: true }, pairedItem: { item: 0 } }]);
		});

		it('returns the rows of a SELECT after an executable comment', async () => {
			fakeConnection.query.mockResolvedValueOnce([
				[{ affectedRows: 0 }, [{ id: 1 }, { id: 2 }]],
				[undefined, COLUMNS],
			]);

			const result = await runner()([
				{ query: '/*!40101 SET NAMES utf8mb4 */; SELECT id FROM notes', values: [] },
			]);

			expect(result).toEqual([
				{ json: { id: 1 }, pairedItem: { item: 0 } },
				{ json: { id: 2 }, pairedItem: { item: 0 } },
			]);
		});

		it('returns the rows of each statement when quoted text has a quote', async () => {
			fakeConnection.query.mockResolvedValueOnce([
				[[{ v: 1 }], [{ v: "it's" }]],
				[COLUMNS, COLUMNS],
			]);

			const result = await runner()([{ query: 'SELECT 1 AS v; SELECT "it\'s" AS v', values: [] }]);

			expect(result).toEqual([
				{ json: { v: 1 }, pairedItem: { item: 0 } },
				{ json: { v: "it's" }, pairedItem: { item: 0 } },
			]);
		});

		it.each([';', ' ;\n;'])('does not send a query that is only separators: %j', async (query) => {
			const result = await runner()([{ query, values: [] }]);

			expect(fakeConnection.query).not.toHaveBeenCalled();
			expect(result).toEqual([{ json: { success: true }, pairedItem: { item: 0 } }]);
		});

		it('sends a query without the separators before its first statement', async () => {
			fakeConnection.query.mockResolvedValueOnce([[{ a: 1 }], COLUMNS]);

			const result = await runner()([{ query: '; ;\nSELECT ? AS a;', values: [1] }]);

			expect(fakeConnection.query).toHaveBeenCalledWith('SELECT 1 AS a;');
			expect(result).toEqual([{ json: { a: 1 }, pairedItem: { item: 0 } }]);
		});

		it.each([2.3, 2.5])(
			'returns no item for a SELECT without rows that has a separator in a value at typeVersion %s',
			async (nodeVersion) => {
				fakeConnection.query.mockResolvedValueOnce([[], COLUMNS]);

				const result = await runner(
					false,
					nodeVersion,
				)([{ query: 'SELECT id FROM notes WHERE val = ?', values: ['a;b'] }]);

				expect(result).toEqual([]);
			},
		);

		it('does not send an empty query', async () => {
			const result = await runner()([{ query: '  ', values: [] }]);

			expect(fakeConnection.query).not.toHaveBeenCalled();
			expect(result).toEqual([{ json: { success: true }, pairedItem: { item: 0 } }]);
		});
	});

	describe('in transaction mode, a syntax error in a later item', () => {
		const syntaxError = Object.assign(
			new Error(
				"You have an error in your SQL syntax; check the manual that corresponds to your MySQL server version for the right syntax to use near 'FORM notes' at line 1",
			),
			{ code: 'ER_PARSE_ERROR' },
		);
		const queries = [
			{ query: 'SELECT 1', values: [], itemIndex: 0 },
			{ query: 'SELECT * FORM notes', values: [], itemIndex: 1 },
		];
		const runner = (continueOnFail: boolean) =>
			configureQueryRunner.call(
				createMockExecuteFunction({}, mySqlMockNode, continueOnFail),
				{ queryBatching: BATCH_MODE.TRANSACTION, nodeVersion: 2.5 },
				createFakePool(fakeConnection),
			);

		beforeEach(() => {
			fakeConnection.query.mockResolvedValueOnce([[{ 1: 1 }]]).mockRejectedValueOnce(syntaxError);
		});

		it('rolls back and returns an error item', async () => {
			const result = await runner(true)(queries);

			expect(fakeConnection.rollback).toHaveBeenCalledTimes(1);
			expect(fakeConnection.commit).not.toHaveBeenCalled();
			expect(result[1]).toMatchObject({
				json: { message: "You have an error in your SQL syntax on line 1 near 'FORM notes'" },
				pairedItem: { item: 1 },
			});
		});

		it('rolls back and throws a node error when the error has no message', async () => {
			fakeConnection.query.mockReset().mockRejectedValueOnce({});

			await expect(runner(false)(queries)).rejects.toThrow(NodeOperationError);

			expect(fakeConnection.rollback).toHaveBeenCalledTimes(1);
			expect(fakeConnection.release).toHaveBeenCalledTimes(1);
		});

		it('rolls back and returns an error item when the error has no message', async () => {
			fakeConnection.query.mockReset().mockRejectedValueOnce({});

			const result = await runner(true)(queries);

			expect(result).toHaveLength(1);
			expect(result[0]).toMatchObject({ pairedItem: { item: 0 } });
			expect(result[0].error).toBeInstanceOf(NodeOperationError);
			expect(fakeConnection.rollback).toHaveBeenCalledTimes(1);
		});

		it('rolls back and throws the syntax error', async () => {
			await expect(runner(false)(queries)).rejects.toThrow(
				"You have an error in your SQL syntax on line 1 near 'FORM notes'",
			);

			expect(fakeConnection.rollback).toHaveBeenCalledTimes(1);
			expect(fakeConnection.release).toHaveBeenCalledTimes(1);
		});

		it('throws the syntax error when the rollback fails', async () => {
			fakeConnection.rollback.mockRejectedValueOnce(new Error('Connection lost'));

			await expect(runner(false)(queries)).rejects.toThrow(
				"You have an error in your SQL syntax on line 1 near 'FORM notes'",
			);

			expect(fakeConnection.release).toHaveBeenCalledTimes(1);
		});

		it('returns an error item with the syntax error when the rollback fails', async () => {
			fakeConnection.rollback.mockRejectedValueOnce(new Error('Connection lost'));

			const result = await runner(true)(queries);

			expect(result[1]).toMatchObject({
				json: { message: "You have an error in your SQL syntax on line 1 near 'FORM notes'" },
				pairedItem: { item: 1 },
			});
			expect(fakeConnection.release).toHaveBeenCalledTimes(1);
		});
	});

	describe('in transaction mode, query text of a later item that cannot be formatted', () => {
		it('rolls back once and returns an error item for that item', async () => {
			fakeConnection.query.mockResolvedValueOnce([[{ 1: 1 }]]);

			const result = await configureQueryRunner.call(
				createMockExecuteFunction({}, mySqlMockNode, true),
				{ queryBatching: BATCH_MODE.TRANSACTION, nodeVersion: 2.5 },
				createFakePool(fakeConnection),
			)([
				{ query: 'SELECT ?', values: [1], itemIndex: 0 },
				{ query: `SELECT ?, 'a${BACKSLASH}${QUOTE}b'`, values: [2], itemIndex: 1 },
			]);

			expect(fakeConnection.query).toHaveBeenCalledTimes(1);
			expect(fakeConnection.rollback).toHaveBeenCalledTimes(1);
			expect(fakeConnection.release).toHaveBeenCalledTimes(1);
			expect(fakeConnection.commit).not.toHaveBeenCalled();
			expect(result[1]).toMatchObject({
				json: { message: QUOTE_AFTER_BACKSLASH_MESSAGE },
				pairedItem: { item: 1 },
			});
		});
	});
});
