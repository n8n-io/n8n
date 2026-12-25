import mysql2 from 'mysql2/promise';
import type { Readable } from 'node:stream';
import type { Mock } from 'vitest';
import type {
	IDataObject,
	IExecuteFunctions,
	IGetNodeParameterOptions,
	INode,
	INodeExecutionData,
	INodeParameters,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { createMockExecuteFunction } from '@test/nodes/Helpers';

import * as deleteTable from '../../v2/actions/database/deleteTable.operation';
import * as executeQuery from '../../v2/actions/database/executeQuery.operation';
import * as insert from '../../v2/actions/database/insert.operation';
import * as select from '../../v2/actions/database/select.operation';
import * as update from '../../v2/actions/database/update.operation';
import * as upsert from '../../v2/actions/database/upsert.operation';
import type { Mysql2Pool, QueryRunner, QueryWithValues } from '../../v2/helpers/interfaces';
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

const fakeConnection = {
	format(query: string, values: any[]) {
		return formatPool.format(query, values);
	},
	query: vi.fn(async (_query = '') => [{}]),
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

const emptyInputItems = [{ json: {}, pairedItem: { item: 0, input: undefined } }];

describe('Test MySql V2, operations', () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	afterAll(async () => {
		await formatPool.end();
	});

	it('should have all operations', () => {
		expect(deleteTable.execute).toBeDefined();
		expect(deleteTable.description).toBeDefined();
		expect(executeQuery.execute).toBeDefined();
		expect(executeQuery.description).toBeDefined();
		expect(insert.execute).toBeDefined();
		expect(insert.description).toBeDefined();
		expect(select.execute).toBeDefined();
		expect(select.description).toBeDefined();
		expect(update.execute).toBeDefined();
		expect(update.description).toBeDefined();
		expect(upsert.execute).toBeDefined();
		expect(upsert.description).toBeDefined();
	});

	it('deleteTable: drop, should call runQueries with', async () => {
		const nodeParameters: IDataObject = {
			operation: 'deleteTable',
			table: {
				__rl: true,
				value: 'test_table',
				mode: 'list',
				cachedResultName: 'test_table',
			},
			deleteCommand: 'drop',
			options: {},
		};

		const nodeOptions = nodeParameters.options as IDataObject;

		const pool = createFakePool(fakeConnection);

		const poolQuerySpy = vi.spyOn(pool, 'query');

		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, mySqlMockNode);

		const runQueries: QueryRunner = configureQueryRunner.call(
			fakeExecuteFunction,
			nodeOptions,
			pool,
		);

		const result = await deleteTable.execute.call(fakeExecuteFunction, emptyInputItems, runQueries);

		expect(result).toBeDefined();
		expect(result).toEqual([{ json: { success: true }, pairedItem: [{ item: 0 }] }]);

		expect(poolQuerySpy).toBeCalledTimes(1);
		expect(poolQuerySpy).toBeCalledWith('DROP TABLE IF EXISTS `test_table`');
	});

	it('deleteTable: truncate, should call runQueries with', async () => {
		const nodeParameters: IDataObject = {
			operation: 'deleteTable',
			table: {
				__rl: true,
				value: 'test_table',
				mode: 'list',
				cachedResultName: 'test_table',
			},
			deleteCommand: 'truncate',
			options: {},
		};

		const nodeOptions = nodeParameters.options as IDataObject;

		const pool = createFakePool(fakeConnection);

		const poolQuerySpy = vi.spyOn(pool, 'query');

		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, mySqlMockNode);

		const runQueries: QueryRunner = configureQueryRunner.call(
			fakeExecuteFunction,
			nodeOptions,
			pool,
		);

		const result = await deleteTable.execute.call(fakeExecuteFunction, emptyInputItems, runQueries);

		expect(result).toBeDefined();
		expect(result).toEqual([{ json: { success: true }, pairedItem: [{ item: 0 }] }]);

		expect(poolQuerySpy).toBeCalledTimes(1);
		expect(poolQuerySpy).toBeCalledWith('TRUNCATE TABLE `test_table`');
	});

	it('deleteTable: delete, should call runQueries with', async () => {
		const nodeParameters: IDataObject = {
			operation: 'deleteTable',
			table: {
				__rl: true,
				value: 'test_table',
				mode: 'list',
				cachedResultName: 'test_table',
			},
			deleteCommand: 'delete',
			where: {
				values: [
					{
						column: 'id',
						condition: 'equal',
						value: '1',
					},
					{
						column: 'name',
						condition: 'LIKE',
						value: 'some%',
					},
				],
			},
			options: {},
		};

		const nodeOptions = nodeParameters.options as IDataObject;

		const pool = createFakePool(fakeConnection);

		const poolQuerySpy = vi.spyOn(pool, 'query');

		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, mySqlMockNode);

		const runQueries: QueryRunner = configureQueryRunner.call(
			fakeExecuteFunction,
			nodeOptions,
			pool,
		);

		const result = await deleteTable.execute.call(fakeExecuteFunction, emptyInputItems, runQueries);

		expect(result).toBeDefined();
		expect(result).toEqual([{ json: { success: true }, pairedItem: [{ item: 0 }] }]);

		expect(poolQuerySpy).toBeCalledTimes(1);
		expect(poolQuerySpy).toBeCalledWith(
			"DELETE FROM `test_table` WHERE `id` = '1' AND `name` LIKE 'some%'",
		);
	});

	it('deleteTable: delete, should throw on invalid where clause', async () => {
		const nodeParameters: IDataObject = {
			operation: 'deleteTable',
			table: {
				__rl: true,
				value: 'test_table',
				mode: 'list',
				cachedResultName: 'test_table',
			},
			deleteCommand: 'delete',
			where: {
				values: [
					{
						column: 'id',
						condition: '=1; select 1,2; -- -',
						value: '1',
					},
				],
			},
			options: {},
		};

		const nodeOptions = nodeParameters.options as IDataObject;

		const pool = createFakePool(fakeConnection);

		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, mySqlMockNode);

		const runQueries: QueryRunner = configureQueryRunner.call(
			fakeExecuteFunction,
			nodeOptions,
			pool,
		);

		const promise = deleteTable.execute.call(fakeExecuteFunction, emptyInputItems, runQueries);

		await expect(promise).rejects.toThrow('Invalid where clause');
	});

	it('deleteTable: delete, should route prep error to error output when continueOnFail is true', async () => {
		const nodeParameters: IDataObject = {
			operation: 'deleteTable',
			table: {
				__rl: true,
				value: 'test_table',
				mode: 'list',
				cachedResultName: 'test_table',
			},
			deleteCommand: 'delete',
			where: {
				values: [{ column: 'id', condition: '=1; select 1,2; -- -', value: '1' }],
			},
			options: {},
		};

		const mockRunQueries = vi.fn(async () => []);
		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, mySqlMockNode, true);

		const result = await deleteTable.execute.call(
			fakeExecuteFunction,
			emptyInputItems,
			mockRunQueries as unknown as QueryRunner,
		);

		expect(result).toHaveLength(1);
		expect(result[0].error).toBeDefined();
		expect(result[0].pairedItem).toEqual({ item: 0 });
		expect(mockRunQueries).not.toHaveBeenCalled();
	});

	it('executeQuery, should call runQueries with', async () => {
		const nodeParameters: IDataObject = {
			operation: 'executeQuery',
			query:
				"DROP TABLE IF EXISTS $1:name;\ncreate table $1:name (id INT, name TEXT);\ninsert into $1:name (id, name) values (1, 'test 1');\nselect * from $1:name;\n",
			options: {
				queryBatching: 'independently',
				queryReplacement: 'test_table',
			},
		};

		const nodeOptions = nodeParameters.options as IDataObject;

		const fakeConnectionCopy = { ...fakeConnection };

		// The four statements run as one batch: three results without rows, then the SELECT rows
		fakeConnectionCopy.query = vi.fn(async () => [
			[{}, {}, {}, [{ id: 1, name: 'test 1' }]],
			[undefined, undefined, undefined, [{ name: 'id' }, { name: 'name' }]],
		]);
		const pool = createFakePool(fakeConnectionCopy);

		const connectionQuerySpy = vi.spyOn(fakeConnectionCopy, 'query');

		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, mySqlMockNode);

		const runQueries: QueryRunner = configureQueryRunner.call(
			fakeExecuteFunction,
			nodeOptions,
			pool,
		);

		const result = await executeQuery.execute.call(
			fakeExecuteFunction,
			emptyInputItems,
			runQueries,
			nodeOptions,
		);

		expect(result).toBeDefined();
		expect(result).toEqual([
			{
				json: {
					id: 1,
					name: 'test 1',
				},
				pairedItem: {
					item: 0,
				},
			},
		]);

		expect(connectionQuerySpy).toBeCalledTimes(1);
		expect(connectionQuerySpy).toBeCalledWith(
			"DROP TABLE IF EXISTS `test_table`;\ncreate table `test_table` (id INT, name TEXT);\ninsert into `test_table` (id, name) values (1, 'test 1');\nselect * from `test_table`;\n",
		);
	});
	it('executeQuery, should parse numbers', async () => {
		const nodeParameters: IDataObject = {
			operation: 'executeQuery',
			query: 'SELECT * FROM users LIMIT $1, $2',
			options: {
				queryBatching: 'independently',
				queryReplacement: '2, 5',
				nodeVersion: 2.3,
			},
		};

		const nodeOptions = nodeParameters.options as IDataObject;

		const fakeConnectionCopy = { ...fakeConnection };

		fakeConnectionCopy.query = vi.fn(async (query?: string) => {
			return [{ query }];
		});
		const pool = createFakePool(fakeConnectionCopy);

		const connectionQuerySpy = vi.spyOn(fakeConnectionCopy, 'query');

		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, {
			...mySqlMockNode,
			parameters: nodeParameters as INodeParameters,
		});

		const runQueries: QueryRunner = configureQueryRunner.call(
			fakeExecuteFunction,
			nodeOptions,
			pool,
		);

		const result = await executeQuery.execute.call(
			fakeExecuteFunction,
			emptyInputItems,
			runQueries,
			nodeOptions,
		);

		expect(result).toBeDefined();

		expect(connectionQuerySpy).toBeCalledWith('SELECT * FROM users LIMIT 2, 5');
	});

	it.each([
		{ nodeVersion: 2.6, expected: "select '1$&2', '1$$2', '^[0-9]+$'" },
		{ nodeVersion: 2.5, expected: "select '1{{ $json.sql }}2', '1$2', '^[0-9]+" },
	])(
		'executeQuery, should insert the resolved query for version $nodeVersion',
		async ({ nodeVersion, expected }) => {
			const nodeParameters: IDataObject = {
				operation: 'executeQuery',
				query: '{{ $json.sql }}',
				options: { nodeVersion },
			};
			const nodeOptions = nodeParameters.options as IDataObject;
			const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, mySqlMockNode);
			fakeExecuteFunction.evaluateExpression = vi
				.fn()
				.mockReturnValue("select '1$&2', '1$$2', '^[0-9]+$'");
			const runQueries = vi.fn(async () => []);

			await executeQuery.execute.call(
				fakeExecuteFunction,
				emptyInputItems,
				runQueries,
				nodeOptions,
			);

			expect(runQueries).toHaveBeenCalledWith([{ query: expected, values: [], itemIndex: 0 }]);
		},
	);

	it('executeQuery, should keep a resolved value out of another parameter slot', async () => {
		// Raw, unevaluated node config, as it's stored in the workflow.
		const rawParameters: IDataObject = {
			operation: 'executeQuery',
			query: 'SELECT * FROM users WHERE name = $1 AND city = $2',
			options: {
				queryBatching: 'independently',
				queryReplacement: '={{ $json.name }},Springfield',
				nodeVersion: 2.5,
			},
		};
		// What n8n would hand back for the whole evaluated "options" collection.
		const evaluatedOptions: IDataObject = {
			queryBatching: 'independently',
			queryReplacement: 'Doe, Jane,Springfield',
			nodeVersion: 2.5,
		};

		const fakeConnectionCopy = { ...fakeConnection };

		fakeConnectionCopy.query = vi.fn(async (query?: string) => {
			return [{ query }];
		});
		const pool = createFakePool(fakeConnectionCopy);

		const connectionQuerySpy = vi.spyOn(fakeConnectionCopy, 'query');

		const fakeExecuteFunction = createMockExecuteFunction(rawParameters, {
			...mySqlMockNode,
			parameters: rawParameters as INodeParameters,
		});
		fakeExecuteFunction.getNodeParameter = vi.fn().mockImplementation((name: string) => {
			if (name === 'query') return rawParameters.query;
			if (name === 'options') return evaluatedOptions;
			return undefined;
		});
		fakeExecuteFunction.evaluateExpression = vi
			.fn()
			.mockImplementation((expr: string) => (expr === '{{ $json.name }}' ? 'Doe, Jane' : expr));

		const runQueries: QueryRunner = configureQueryRunner.call(
			fakeExecuteFunction,
			evaluatedOptions,
			pool,
		);

		await executeQuery.execute.call(
			fakeExecuteFunction,
			emptyInputItems,
			runQueries,
			evaluatedOptions,
		);

		expect(connectionQuerySpy).toBeCalledWith(
			"SELECT * FROM users WHERE name = 'Doe, Jane' AND city = 'Springfield'",
		);
	});

	it('executeQuery, should route parameter validation error to error output when continueOnFail is true', async () => {
		const nodeParameters: IDataObject = {
			operation: 'executeQuery',
			query: '$1',
			options: {},
		};

		const nodeOptions: IDataObject = { nodeVersion: 2.5 };
		const mockRunQueries = vi.fn(async () => []);

		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, mySqlMockNode, true);

		const result = await executeQuery.execute.call(
			fakeExecuteFunction,
			emptyInputItems,
			mockRunQueries as unknown as QueryRunner,
			nodeOptions,
		);

		expect(result).toHaveLength(1);
		expect(result[0].json).toHaveProperty('message');
		expect(result[0].pairedItem).toEqual({ item: 0 });
		expect(result[0].error).toBeDefined();
		expect(result[0].error?.message).toContain('$1');
		expect(mockRunQueries).not.toHaveBeenCalled();
	});

	it('executeQuery, should throw parameter validation error when continueOnFail is false', async () => {
		const nodeParameters: IDataObject = {
			operation: 'executeQuery',
			query: '$1',
			options: {},
		};

		const nodeOptions: IDataObject = { nodeVersion: 2.5 };
		const mockRunQueries = vi.fn(async () => []);

		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, mySqlMockNode, false);

		const promise = executeQuery.execute.call(
			fakeExecuteFunction,
			emptyInputItems,
			mockRunQueries as unknown as QueryRunner,
			nodeOptions,
		);

		await expect(promise).rejects.toThrow(
			'Parameter $1 referenced in query but no replacement value provided',
		);
		expect(mockRunQueries).not.toHaveBeenCalled();
	});

	it('executeQuery, should route error item before success items when a preceding item fails query preparation', async () => {
		const nodeOptions: IDataObject = { nodeVersion: 2.5 };

		const fakeExecuteFunction = {
			getNodeParameter(parameterName: string, itemIndex: number, fallbackValue?: IDataObject) {
				if (parameterName === 'query') {
					return itemIndex === 0 ? '$1' : 'SELECT 1';
				}
				return fallbackValue ?? {};
			},
			getNode() {
				return mySqlMockNode;
			},
			continueOnFail() {
				return true;
			},
		} as unknown as IExecuteFunctions;

		const successResult: INodeExecutionData = { json: { success: true }, pairedItem: { item: 1 } };
		const mockRunQueries = vi.fn(async () => [successResult]);

		const inputItems: INodeExecutionData[] = [
			{ json: { a: 1 }, pairedItem: { item: 0, input: undefined } },
			{ json: { b: 2 }, pairedItem: { item: 1, input: undefined } },
		];

		const result = await executeQuery.execute.call(
			fakeExecuteFunction,
			inputItems,
			mockRunQueries as unknown as QueryRunner,
			nodeOptions,
		);

		// Item 0 failed preparation → error item with original index 0 and top-level error
		expect(result[0].json).toHaveProperty('message');
		expect(result[0].pairedItem).toEqual({ item: 0 });
		expect(result[0].error).toBeDefined();

		// runQueries was called with the valid query carrying its original itemIndex (1)
		expect(mockRunQueries).toHaveBeenCalledWith([{ query: 'SELECT 1', values: [], itemIndex: 1 }]);

		// Success result from runQueries is appended after error items
		expect(result[1].json).toEqual({ success: true });
	});

	it('select, should call runQueries with', async () => {
		const nodeParameters: IDataObject = {
			operation: 'select',
			table: {
				__rl: true,
				value: 'test_table',
				mode: 'list',
				cachedResultName: 'test_table',
			},
			limit: 2,
			where: {
				values: [
					{
						column: 'id',
						condition: '>',
						value: '1',
					},
					{
						column: 'name',
						condition: '=',
						value: 'test',
					},
				],
			},
			combineConditions: 'OR',
			sort: {
				values: [
					{
						column: 'id',
						direction: 'DESC',
					},
				],
			},
			options: {
				queryBatching: 'transaction',
				detailedOutput: false,
			},
		};

		const nodeOptions = nodeParameters.options as IDataObject;

		const pool = createFakePool(fakeConnection);

		const connectionQuerySpy = vi.spyOn(fakeConnection, 'query');

		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, mySqlMockNode);

		const runQueries: QueryRunner = configureQueryRunner.call(
			fakeExecuteFunction,
			{ ...nodeOptions, nodeVersion: 2 },
			pool,
		);

		const result = await select.execute.call(
			fakeExecuteFunction,
			emptyInputItems,
			runQueries,
			nodeOptions,
			pool,
		);

		expect(result).toBeDefined();
		expect(result).toEqual([{ json: { success: true }, pairedItem: { item: 0 } }]);

		const connectionBeginTransactionSpy = vi.spyOn(fakeConnection, 'beginTransaction');
		const connectionCommitSpy = vi.spyOn(fakeConnection, 'commit');

		expect(connectionBeginTransactionSpy).toBeCalledTimes(1);

		expect(connectionQuerySpy).toBeCalledTimes(1);
		expect(connectionQuerySpy).toBeCalledWith(
			"SELECT * FROM `test_table` WHERE `id` > 1 OR `name` = 'test' ORDER BY `id` DESC LIMIT 2",
		);

		expect(connectionCommitSpy).toBeCalledTimes(1);
	});

	it('select, should throw on invalid where clause', async () => {
		const nodeParameters: IDataObject = {
			operation: 'select',
			table: {
				__rl: true,
				value: 'test_table',
				mode: 'list',
				cachedResultName: 'test_table',
			},
			limit: 2,
			where: {
				values: [
					{
						column: 'id',
						condition: '=1; select 1,2; -- -',
						value: '1',
					},
				],
			},
			combineConditions: 'OR',
			sort: {
				values: [
					{
						column: 'id',
						direction: 'DESC',
					},
				],
			},
			options: {
				queryBatching: 'transaction',
				detailedOutput: false,
			},
		};

		const nodeOptions = nodeParameters.options as IDataObject;

		const pool = createFakePool(fakeConnection);

		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, mySqlMockNode);

		const runQueries: QueryRunner = configureQueryRunner.call(
			fakeExecuteFunction,
			{ ...nodeOptions, nodeVersion: 2 },
			pool,
		);

		const promise = select.execute.call(
			fakeExecuteFunction,
			emptyInputItems,
			runQueries,
			nodeOptions,
			pool,
		);

		await expect(promise).rejects.toThrow('Invalid where clause');
	});

	it('select, should route prep error to error output when continueOnFail is true', async () => {
		const nodeParameters: IDataObject = {
			operation: 'select',
			table: {
				__rl: true,
				value: 'test_table',
				mode: 'list',
				cachedResultName: 'test_table',
			},
			limit: 2,
			where: {
				values: [{ column: 'id', condition: '=1; select 1,2; -- -', value: '1' }],
			},
			combineConditions: 'OR',
			options: {},
		};

		const mockRunQueries = vi.fn(async () => []);
		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, mySqlMockNode, true);

		const result = await select.execute.call(
			fakeExecuteFunction,
			emptyInputItems,
			mockRunQueries as unknown as QueryRunner,
			nodeParameters.options as IDataObject,
			createFakePool(fakeConnection),
		);

		expect(result).toHaveLength(1);
		expect(result[0].error).toBeDefined();
		expect(result[0].pairedItem).toEqual({ item: 0 });
		expect(mockRunQueries).not.toHaveBeenCalled();
	});

	it('select, should replace direction with ASC or DESC', async () => {
		const nodeParameters: IDataObject = {
			operation: 'select',
			table: {
				__rl: true,
				value: 'test_table',
				mode: 'list',
				cachedResultName: 'test_table',
			},
			limit: 2,
			where: {
				values: [
					{
						column: 'id',
						condition: '>',
						value: '1',
					},
					{
						column: 'name',
						condition: '=',
						value: 'test',
					},
				],
			},
			combineConditions: 'OR',
			sort: {
				values: [
					{
						column: 'id',
						direction: 'DESC; Select 1,2; -- -',
					},
				],
			},
			options: {
				queryBatching: 'transaction',
				detailedOutput: false,
			},
		};

		const nodeOptions = nodeParameters.options as IDataObject;

		const pool = createFakePool(fakeConnection);

		const connectionQuerySpy = vi.spyOn(fakeConnection, 'query');

		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, mySqlMockNode);

		const runQueries: QueryRunner = configureQueryRunner.call(
			fakeExecuteFunction,
			{ ...nodeOptions, nodeVersion: 2 },
			pool,
		);

		const result = await select.execute.call(
			fakeExecuteFunction,
			emptyInputItems,
			runQueries,
			nodeOptions,
			pool,
		);

		expect(result).toBeDefined();
		expect(result).toEqual([{ json: { success: true }, pairedItem: { item: 0 } }]);

		const connectionBeginTransactionSpy = vi.spyOn(fakeConnection, 'beginTransaction');
		const connectionCommitSpy = vi.spyOn(fakeConnection, 'commit');

		expect(connectionBeginTransactionSpy).toBeCalledTimes(1);

		expect(connectionQuerySpy).toBeCalledTimes(1);
		expect(connectionQuerySpy).toBeCalledWith(
			"SELECT * FROM `test_table` WHERE `id` > 1 OR `name` = 'test' ORDER BY `id` DESC LIMIT 2",
		);

		expect(connectionCommitSpy).toBeCalledTimes(1);
	});

	describe('select, startAfter', () => {
		const baseParameters: IDataObject = {
			operation: 'select',
			table: {
				__rl: true,
				value: 'test_table',
				mode: 'list',
				cachedResultName: 'test_table',
			},
			limit: 2,
			sort: {},
			options: {
				queryBatching: 'transaction',
				detailedOutput: false,
			},
		};

		const createCatalogPool = (emptyTextRows: unknown[] = []) => {
			const pool = createFakePool(fakeConnection);
			vi.mocked(pool.query).mockImplementation((async (sql: string) =>
				sql.startsWith('SELECT 1') ? [emptyTextRows, []] : [catalogRows, []]) as never);
			return pool;
		};
		const catalogRows = [
			// One row set answers both SHOW INDEX and SHOW COLUMNS
			{
				Non_unique: 0,
				Key_name: 'PRIMARY',
				Column_name: 'id',
				Null: '',
				Field: 'id',
				Type: 'int',
			},
			{
				Non_unique: 0,
				Key_name: 'uq_email',
				Column_name: 'email',
				Null: 'YES',
				Field: 'email',
				Type: 'varchar(64)',
			},
			{
				Non_unique: 0,
				Key_name: 'uq_code',
				Column_name: 'code',
				Null: '',
				Field: 'code',
				Type: 'varchar(8)',
			},
			{
				Non_unique: 0,
				Key_name: 'uq_created',
				Column_name: 'created',
				Null: '',
				Field: 'created',
				Type: 'datetime',
			},
			{
				Non_unique: 0,
				Key_name: 'uq_price',
				Column_name: 'price',
				Null: '',
				Field: 'price',
				Type: 'decimal(10,2)',
			},
		];

		const runSelect = async (
			nodeParameters: IDataObject,
			pool: Mysql2Pool,
			inputItems = emptyInputItems,
		) => {
			const nodeOptions = nodeParameters.options as IDataObject;
			const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, mySqlMockNode);
			const runQueries: QueryRunner = configureQueryRunner.call(
				fakeExecuteFunction,
				{ ...nodeOptions, nodeVersion: 2 },
				pool,
			);
			return await select.execute.call(
				fakeExecuteFunction,
				inputItems,
				runQueries,
				nodeOptions,
				pool,
			);
		};

		it('first page: should add ORDER BY on the cursor column without a predicate', async () => {
			const pool = createCatalogPool();
			const connectionQuerySpy = vi.spyOn(fakeConnection, 'query');

			await runSelect(
				{ ...baseParameters, startAfter: { values: { column: 'id', value: '' } } },
				pool,
			);

			expect(connectionQuerySpy).toHaveBeenCalledWith(
				'SELECT * FROM `test_table` ORDER BY `id` ASC LIMIT 2',
			);
		});

		it('next page: should wrap the existing WHERE and page down when the cursor column sorts DESC', async () => {
			const pool = createCatalogPool();
			const connectionQuerySpy = vi.spyOn(fakeConnection, 'query');

			await runSelect(
				{
					...baseParameters,
					where: {
						values: [
							{ column: 'id', condition: '>', value: '1' },
							{ column: 'name', condition: '=', value: 'test' },
						],
					},
					combineConditions: 'OR',
					sort: { values: [{ column: 'id', direction: 'DESC' }] },
					startAfter: { values: { column: 'id', value: '5' } },
				},
				pool,
			);

			expect(connectionQuerySpy).toHaveBeenCalledWith(
				"SELECT * FROM `test_table` WHERE (`id` > 1 OR `name` = 'test') AND `id` < '5' ORDER BY `id` DESC LIMIT 2",
			);
		});

		it('should look up the unique columns in the chosen database', async () => {
			const pool = createCatalogPool();
			const connectionQuerySpy = vi.spyOn(fakeConnection, 'query');

			await runSelect(
				{
					...baseParameters,
					database: { __rl: true, mode: 'name', value: 'other_db' },
					startAfter: { values: { column: 'id', value: '' } },
				},
				pool,
			);

			expect(pool.query).toHaveBeenCalledWith('SHOW INDEX FROM `other_db`.`test_table`');
			expect(connectionQuerySpy).toHaveBeenCalledWith(
				'SELECT * FROM `other_db`.`test_table` ORDER BY `id` ASC LIMIT 2',
			);
		});

		it.each(['name', 'does_not_exist'])(
			'should throw when the cursor column "%s" is not unique',
			async (column) => {
				const pool = createCatalogPool();
				const mockRunQueries = vi.fn(async () => []);
				const fakeExecuteFunction = createMockExecuteFunction(
					{ ...baseParameters, startAfter: { values: { column, value: '5' } } },
					mySqlMockNode,
				);

				const promise = select.execute.call(
					fakeExecuteFunction,
					emptyInputItems,
					mockRunQueries as unknown as QueryRunner,
					baseParameters.options as IDataObject,
					pool,
				);

				await expect(promise).rejects.toThrow(NodeOperationError);
				await expect(promise).rejects.toThrow(
					`Column "${column}" has no unique index that Start After can use`,
				);
				expect(mockRunQueries).not.toHaveBeenCalled();
			},
		);

		it('should return an error item for a non-unique column when continueOnFail is true', async () => {
			const pool = createCatalogPool();
			const mockRunQueries = vi.fn(async () => []);
			const fakeExecuteFunction = createMockExecuteFunction(
				{ ...baseParameters, startAfter: { values: { column: 'name', value: '5' } } },
				mySqlMockNode,
				true,
			);

			const result = await select.execute.call(
				fakeExecuteFunction,
				emptyInputItems,
				mockRunQueries as unknown as QueryRunner,
				baseParameters.options as IDataObject,
				pool,
			);

			expect(result).toHaveLength(1);
			expect(result[0].error).toBeDefined();
			expect(result[0].json.message).toContain('Column "name"');
			expect(mockRunQueries).not.toHaveBeenCalled();
		});

		it.each([
			[
				'the cursor column is not the first sort rule',
				{ sort: { values: [{ column: 'name', direction: 'ASC' }] } },
				'Sort by "id" first',
			],
			[
				'Output Columns leaves out the cursor column',
				{ options: { outputColumns: ['name'] } },
				'Add "id" to Output Columns',
			],
			[
				'the cursor column can be null',
				{ startAfter: { values: { column: 'email', value: '5' } } },
				'Column "email" can be null',
			],
			[
				'Start After has no column',
				{ startAfter: { values: { column: '', value: '5' } } },
				'Choose a column in Start After',
			],
			[
				'the type of the cursor column is not supported',
				{ startAfter: { values: { column: 'created', value: '' } } },
				'Start After does not support the column "created" of type datetime',
			],
			[
				'a DECIMAL cursor column is output as a number',
				{
					startAfter: { values: { column: 'price', value: '5' } },
					options: { decimalNumbers: true },
				},
				'Turn off Output Decimals as Numbers to page by "price"',
			],
		])('should throw when %s', async (_, overrides, message) => {
			const pool = createCatalogPool();
			const promise = runSelect(
				{ ...baseParameters, startAfter: { values: { column: 'id', value: '5' } }, ...overrides },
				pool,
			);

			await expect(promise).rejects.toThrow(message);
		});

		it('should throw when a text cursor column has empty text and Value is empty', async () => {
			const pool = createCatalogPool([{ 1: 1 }]);
			const promise = runSelect(
				{ ...baseParameters, startAfter: { values: { column: 'code', value: '' } } },
				pool,
			);

			await expect(promise).rejects.toThrow('Column "code" has empty text in one row');
			expect(pool.query).toHaveBeenCalledWith(
				"SELECT 1 FROM `test_table` WHERE `code` = '' AND LENGTH(`code`) = 0 LIMIT 1",
			);
		});

		it('should get the first page by a text cursor column without empty text', async () => {
			const pool = createCatalogPool();
			const connectionQuerySpy = vi.spyOn(fakeConnection, 'query');

			await runSelect(
				{ ...baseParameters, startAfter: { values: { column: 'code', value: '' } } },
				pool,
			);

			expect(connectionQuerySpy).toHaveBeenCalledWith(
				'SELECT * FROM `test_table` ORDER BY `code` ASC LIMIT 2',
			);
		});

		it('returnAll: should ignore the cursor and not query the catalog', async () => {
			const pool = createCatalogPool();
			const connectionQuerySpy = vi.spyOn(fakeConnection, 'query');

			await runSelect(
				{
					...baseParameters,
					returnAll: true,
					startAfter: { values: { column: 'id', value: '5' } },
				},
				pool,
			);

			expect(connectionQuerySpy).toHaveBeenCalledWith('SELECT * FROM `test_table`');
			expect(pool.query).not.toHaveBeenCalled();
		});

		it('should query the catalog once per table and re-check every item', async () => {
			const pool = createCatalogPool();
			const mockRunQueries = vi.fn(async () => []);
			const twoItems = [
				{ json: {}, pairedItem: { item: 0 } },
				{ json: {}, pairedItem: { item: 1 } },
			];
			const fakeExecuteFunction = createMockExecuteFunction(
				{ ...baseParameters, startAfter: { values: { column: 'name', value: '5' } } },
				mySqlMockNode,
				true,
			);

			const result = await select.execute.call(
				fakeExecuteFunction,
				twoItems,
				mockRunQueries as unknown as QueryRunner,
				baseParameters.options as IDataObject,
				pool,
			);

			expect(result).toHaveLength(2);
			expect(result[0].json.message).toContain('Column "name"');
			expect(result[1].json.message).toContain('Column "name"');
			expect(mockRunQueries).not.toHaveBeenCalled();
			expect(pool.query).toHaveBeenCalledTimes(2);
		});

		it('should keep a valid cursor item after an invalid one under continueOnFail', async () => {
			const pool = createCatalogPool();
			const mockRunQueries = vi.fn(async () => []);
			const twoItems = [
				{ json: {}, pairedItem: { item: 0 } },
				{ json: {}, pairedItem: { item: 1 } },
			];
			const fakeExecuteFunction = createMockExecuteFunction(baseParameters, mySqlMockNode, true);
			const columnsByItem = ['name', 'id'];
			const getNodeParameter = fakeExecuteFunction.getNodeParameter.bind(fakeExecuteFunction);
			fakeExecuteFunction.getNodeParameter = ((
				name: string,
				itemIndex: number,
				...rest: unknown[]
			) =>
				name === 'startAfter.values'
					? { column: columnsByItem[itemIndex], value: '5' }
					: getNodeParameter(name, itemIndex, ...rest)) as IExecuteFunctions['getNodeParameter'];

			const result = await select.execute.call(
				fakeExecuteFunction,
				twoItems,
				mockRunQueries as unknown as QueryRunner,
				baseParameters.options as IDataObject,
				pool,
			);

			expect(result).toHaveLength(1);
			expect(result[0].json.message).toContain('Column "name"');
			expect(mockRunQueries).toHaveBeenCalledWith([
				{
					query: 'SELECT * FROM `test_table` WHERE `id` > ? ORDER BY `id` ASC LIMIT ?',
					values: ['5', 2],
					itemIndex: 1,
				},
			]);
			expect(pool.query).toHaveBeenCalledTimes(2);
		});

		it('should match the cursor column to the index case-insensitively', async () => {
			const pool = createCatalogPool();
			const mockRunQueries = vi.fn(async () => []);
			const fakeExecuteFunction = createMockExecuteFunction(
				{ ...baseParameters, startAfter: { values: { column: 'ID', value: '5' } } },
				mySqlMockNode,
			);

			await select.execute.call(
				fakeExecuteFunction,
				emptyInputItems,
				mockRunQueries as unknown as QueryRunner,
				baseParameters.options as IDataObject,
				pool,
			);

			expect(mockRunQueries).toHaveBeenCalledWith([
				{
					query: 'SELECT * FROM `test_table` WHERE `ID` > ? ORDER BY `ID` ASC LIMIT ?',
					values: ['5', 2],
					itemIndex: 0,
				},
			]);
		});
	});

	it('insert, should call runQueries with', async () => {
		const nodeParameters: IDataObject = {
			table: {
				__rl: true,
				value: 'test_table',
				mode: 'list',
				cachedResultName: 'test_table',
			},
			dataMode: 'defineBelow',
			valuesToSend: {
				values: [
					{
						column: 'id',
						value: '2',
					},
					{
						column: 'name',
						value: 'name 2',
					},
				],
			},
			options: {
				queryBatching: 'independently',
				priority: 'HIGH_PRIORITY',
				detailedOutput: false,
				skipOnConflict: true,
			},
		};

		const nodeOptions = nodeParameters.options as IDataObject;

		const pool = createFakePool(fakeConnection);

		const connectionQuerySpy = vi.spyOn(fakeConnection, 'query');

		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, mySqlMockNode);

		const runQueries: QueryRunner = configureQueryRunner.call(
			fakeExecuteFunction,
			nodeOptions,
			pool,
		);

		const result = await insert.execute.call(
			fakeExecuteFunction,
			emptyInputItems,
			runQueries,
			nodeOptions,
			pool,
		);

		expect(result).toBeDefined();
		expect(result).toEqual([{ json: { success: true }, pairedItem: { item: 0 } }]);

		expect(connectionQuerySpy).toBeCalledTimes(1);
		expect(connectionQuerySpy).toBeCalledWith(
			"INSERT HIGH_PRIORITY IGNORE INTO `test_table` (`id`, `name`) VALUES ('2','name 2');",
		);
	});

	it('insert, should route prep error to error output when continueOnFail is true', async () => {
		const nodeParameters: IDataObject = {
			operation: 'insert',
			table: {
				__rl: true,
				value: 'test_table',
				mode: 'list',
				cachedResultName: 'test_table',
			},
			dataMode: 'defineBelow',
			valuesToSend: { notValues: [] },
			options: { queryBatching: 'independently' },
		};

		const nodeOptions = nodeParameters.options as IDataObject;
		const mockRunQueries = vi.fn(async () => []);
		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, mySqlMockNode, true);
		const pool = createFakePool(fakeConnection);

		const result = await insert.execute.call(
			fakeExecuteFunction,
			emptyInputItems,
			mockRunQueries as unknown as QueryRunner,
			nodeOptions,
			pool,
		);

		expect(result).toHaveLength(1);
		expect(result[0].error).toBeDefined();
		expect(result[0].pairedItem).toEqual({ item: 0 });
		expect(mockRunQueries).not.toHaveBeenCalled();
	});

	it('update, should call runQueries with', async () => {
		const nodeParameters: IDataObject = {
			operation: 'update',
			table: {
				__rl: true,
				value: 'test_table',
				mode: 'list',
				cachedResultName: 'test_table',
			},
			dataMode: 'autoMapInputData',
			columnToMatchOn: 'id',
			options: {
				queryBatching: 'independently',
			},
		};

		const nodeOptions = nodeParameters.options as IDataObject;

		const pool = createFakePool(fakeConnection);

		const connectionQuerySpy = vi.spyOn(fakeConnection, 'query');

		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, mySqlMockNode);

		const runQueries: QueryRunner = configureQueryRunner.call(
			fakeExecuteFunction,
			nodeOptions,
			pool,
		);

		const inputItems = [
			{
				json: {
					id: 42,
					name: 'test 4',
				},
			},
			{
				json: {
					id: 88,
					name: 'test 88',
				},
			},
		];

		const result = await update.execute.call(
			fakeExecuteFunction,
			inputItems,
			runQueries,
			nodeOptions,
		);

		expect(result).toBeDefined();
		expect(result).toEqual([
			{ json: { success: true }, pairedItem: { item: 0 } },
			{ json: { success: true }, pairedItem: { item: 1 } },
		]);

		expect(connectionQuerySpy).toBeCalledTimes(2);
		expect(connectionQuerySpy).toBeCalledWith(
			"UPDATE `test_table` SET `name` = 'test 4' WHERE `id` = 42",
		);
		expect(connectionQuerySpy).toBeCalledWith(
			"UPDATE `test_table` SET `name` = 'test 88' WHERE `id` = 88",
		);
	});

	it('update, should route prep error to error output when continueOnFail is true', async () => {
		const nodeParameters: IDataObject = {
			operation: 'update',
			table: {
				__rl: true,
				value: 'test_table',
				mode: 'list',
				cachedResultName: 'test_table',
			},
			columnToMatchOn: 'id',
			dataMode: 'defineBelow',
			valuesToSend: { notValues: [] },
			options: {},
		};

		const nodeOptions = nodeParameters.options as IDataObject;
		const mockRunQueries = vi.fn(async () => []);
		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, mySqlMockNode, true);

		const result = await update.execute.call(
			fakeExecuteFunction,
			emptyInputItems,
			mockRunQueries as unknown as QueryRunner,
			nodeOptions,
		);

		expect(result).toHaveLength(1);
		expect(result[0].error).toBeDefined();
		expect(result[0].pairedItem).toEqual({ item: 0 });
		expect(mockRunQueries).not.toHaveBeenCalled();
	});

	it('upsert, should call runQueries with', async () => {
		const nodeParameters: IDataObject = {
			operation: 'upsert',
			table: {
				__rl: true,
				value: 'test_table',
				mode: 'list',
				cachedResultName: 'test_table',
			},
			columnToMatchOn: 'id',
			dataMode: 'autoMapInputData',
			options: {},
		};

		const nodeOptions = nodeParameters.options as IDataObject;

		const pool = createFakePool(fakeConnection);

		const poolQuerySpy = vi.spyOn(pool, 'query');

		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, mySqlMockNode);

		const runQueries: QueryRunner = configureQueryRunner.call(
			fakeExecuteFunction,
			nodeOptions,
			pool,
		);

		const inputItems = [
			{
				json: {
					id: 42,
					name: 'test 4',
				},
			},
			{
				json: {
					id: 88,
					name: 'test 88',
				},
			},
		];

		const result = await upsert.execute.call(
			fakeExecuteFunction,
			inputItems,
			runQueries,
			nodeOptions,
		);

		expect(result).toBeDefined();
		expect(result).toEqual([{ json: { success: true }, pairedItem: [{ item: 0 }, { item: 1 }] }]);

		expect(poolQuerySpy).toBeCalledTimes(1);
		expect(poolQuerySpy).toBeCalledWith(
			"INSERT INTO `test_table`(`id`, `name`) VALUES(42,'test 4') ON DUPLICATE KEY UPDATE `name` = 'test 4'\n;\nINSERT INTO `test_table`(`id`, `name`) VALUES(88,'test 88') ON DUPLICATE KEY UPDATE `name` = 'test 88'",
		);
	});

	it('upsert, should route prep error to error output when continueOnFail is true', async () => {
		const nodeParameters: IDataObject = {
			operation: 'upsert',
			table: {
				__rl: true,
				value: 'test_table',
				mode: 'list',
				cachedResultName: 'test_table',
			},
			columnToMatchOn: 'id',
			dataMode: 'defineBelow',
			valuesToSend: { notValues: [] },
			options: {},
		};

		const nodeOptions = nodeParameters.options as IDataObject;
		const mockRunQueries = vi.fn(async () => []);
		const fakeExecuteFunction = createMockExecuteFunction(nodeParameters, mySqlMockNode, true);

		const result = await upsert.execute.call(
			fakeExecuteFunction,
			emptyInputItems,
			mockRunQueries as unknown as QueryRunner,
			nodeOptions,
		);

		expect(result).toHaveLength(1);
		expect(result[0].error).toBeDefined();
		expect(result[0].pairedItem).toEqual({ item: 0 });
		expect(mockRunQueries).not.toHaveBeenCalled();
	});

	describe('update and upsert, Columns resource mapper from v2.7', () => {
		const table = { __rl: true, value: 'test_table', mode: 'list' };
		const nodeOptions: IDataObject = { nodeVersion: 2.7 };
		const inputItems: INodeExecutionData[] = [{ json: { id: 42, name: 'from input' } }];

		const queriesOf = async (
			operation: typeof update | typeof upsert,
			columns: IDataObject,
			continueOnFail = false,
		) => {
			const runQueries = vi.fn(async (_queries: QueryWithValues[]) => []);
			const result = await operation.execute.call(
				createMockExecuteFunction({ table, columns, options: {} }, mySqlMockNode, continueOnFail),
				inputItems,
				runQueries,
				nodeOptions,
			);
			const queries = (runQueries.mock.calls[0]?.[0] ?? []).map(({ query, values }) =>
				mysql2.format(query, values),
			);
			return { queries, result };
		};

		it('update, should match on a column that is in the mapped set', async () => {
			const { queries } = await queriesOf(update, {
				mappingMode: 'defineBelow',
				value: { id: 7, name: 'mapped', city: 'Berlin' },
				matchingColumns: ['id'],
			});

			expect(queries).toEqual([
				"UPDATE `test_table` SET `name` = 'mapped', `city` = 'Berlin' WHERE `id` = 7",
			]);
		});

		it('update, should throw when the column to match on is not in the mapped set', async () => {
			await expect(
				queriesOf(update, {
					mappingMode: 'defineBelow',
					value: { name: 'mapped' },
					matchingColumns: ['id'],
				}),
			).rejects.toThrow('The column to match on, "id", has no value');
		});

		it('update, should route a column to match on that is not in the mapped set to the error output', async () => {
			const { queries, result } = await queriesOf(
				update,
				{ mappingMode: 'defineBelow', value: { name: 'mapped' }, matchingColumns: ['id'] },
				true,
			);

			expect(queries).toEqual([]);
			expect(result).toHaveLength(1);
			expect(result[0].json.message).toBe('The column to match on, "id", has no value');
		});

		it('update, should take the values and the value to match on from the input item in auto-map mode', async () => {
			const { queries } = await queriesOf(update, {
				mappingMode: 'autoMapInputData',
				value: null,
				matchingColumns: ['id'],
			});

			expect(queries).toEqual(["UPDATE `test_table` SET `name` = 'from input' WHERE `id` = 42"]);
		});

		it('update, should throw when no column to match on is selected', async () => {
			await expect(
				queriesOf(update, { mappingMode: 'defineBelow', value: { id: 1 }, matchingColumns: [] }),
			).rejects.toThrow('Select a column to match on');
		});

		it.each([update, upsert])(
			'should throw when more than one column to match on is selected',
			async (operation) => {
				await expect(
					queriesOf(operation, {
						mappingMode: 'defineBelow',
						value: { id: 1, name: 'a' },
						matchingColumns: ['id', 'name'],
					}),
				).rejects.toThrow('Select only one column to match on');
			},
		);

		it.each([
			['update', update, 'missing', { name: 'mapped' }],
			['update', update, 'null', { id: null, name: 'mapped' }],
			['update', update, 'an empty string', { id: '', name: 'mapped' }],
			['update', update, 'blank text', { id: '  ', name: 'mapped' }],
			['upsert', upsert, 'missing', { name: 'mapped' }],
			['upsert', upsert, 'null', { id: null, name: 'mapped' }],
			['upsert', upsert, 'an empty string', { id: '', name: 'mapped' }],
			['upsert', upsert, 'blank text', { id: '  ', name: 'mapped' }],
		])(
			'%s, should throw when the value to match on is %s',
			async (_name, operation, _case, value) => {
				await expect(
					queriesOf(operation, { mappingMode: 'defineBelow', value, matchingColumns: ['id'] }),
				).rejects.toThrow('The column to match on, "id", has no value');
			},
		);

		it('upsert, should throw when the input item has no value to match on in auto-map mode', async () => {
			await expect(
				queriesOf(upsert, {
					mappingMode: 'autoMapInputData',
					value: null,
					matchingColumns: ['email'],
				}),
			).rejects.toThrow('The column to match on, "email", has no value');
		});

		it.each([update, upsert])(
			'should throw when only the column to match on has a value',
			async (operation) => {
				await expect(
					queriesOf(operation, {
						mappingMode: 'defineBelow',
						value: { id: 1 },
						matchingColumns: ['id'],
					}),
				).rejects.toThrow('There are no columns to update');
			},
		);

		it('should keep a dot in a mapped column name as part of the name', async () => {
			const columns = {
				mappingMode: 'defineBelow',
				value: { 'a.id': 1, 'b.name': 'x' },
				matchingColumns: ['a.id'],
			};

			expect((await queriesOf(update, columns)).queries).toEqual([
				"UPDATE `test_table` SET `b.name` = 'x' WHERE `a.id` = 1",
			]);
			expect((await queriesOf(upsert, columns)).queries).toEqual([
				"INSERT INTO `test_table`(`a.id`, `b.name`) VALUES(1,'x') ON DUPLICATE KEY UPDATE `b.name` = 'x'",
			]);
		});

		it('upsert, should insert the mapped set and update every column except the one to match on', async () => {
			const { queries } = await queriesOf(upsert, {
				mappingMode: 'defineBelow',
				value: { id: 7, name: 'mapped' },
				matchingColumns: ['id'],
			});

			expect(queries).toEqual([
				"INSERT INTO `test_table`(`id`, `name`) VALUES(7,'mapped') ON DUPLICATE KEY UPDATE `name` = 'mapped'",
			]);
		});

		it('upsert, should take the values from the input item in auto-map mode', async () => {
			const { queries } = await queriesOf(upsert, {
				mappingMode: 'autoMapInputData',
				value: null,
				matchingColumns: ['id'],
			});

			expect(queries).toEqual([
				"INSERT INTO `test_table`(`id`, `name`) VALUES(42,'from input') ON DUPLICATE KEY UPDATE `name` = 'from input'",
			]);
		});

		it('should ignore Columns before v2.7', async () => {
			const runQueries = vi.fn(async (_queries: QueryWithValues[]) => []);
			await update.execute.call(
				createMockExecuteFunction(
					{
						table,
						dataMode: 'autoMapInputData',
						columnToMatchOn: 'id',
						columns: { mappingMode: 'defineBelow', value: { id: 1 }, matchingColumns: ['id'] },
						options: {},
					},
					mySqlMockNode,
				),
				inputItems,
				runQueries,
				{ nodeVersion: 2.6 },
			);

			expect(runQueries.mock.calls[0][0]).toEqual([
				{
					query: 'UPDATE `test_table` SET `name` = ? WHERE `id` = ?',
					values: ['from input', 42],
					itemIndex: 0,
				},
			]);
		});

		describe('v2.6 manual mode', () => {
			const manualQueriesOf = async (operation: typeof update | typeof upsert) => {
				const runQueries = vi.fn(async (_queries: QueryWithValues[]) => []);
				await operation.execute.call(
					createMockExecuteFunction(
						{
							table,
							dataMode: 'defineBelow',
							columnToMatchOn: 'email',
							valueToMatchOn: 'bob@example.com',
							valuesToSend: {
								values: [
									{ column: 'name', value: 'Bobby' },
									{ column: 'db.visits', value: 3 },
								],
							},
							options: {},
						},
						mySqlMockNode,
					),
					inputItems,
					runQueries,
					{ nodeVersion: 2.6 },
				);
				return runQueries.mock.calls[0][0].map(({ query, values }) => mysql2.format(query, values));
			};

			it('update, should send the same SQL as before v2.7', async () => {
				expect(await manualQueriesOf(update)).toEqual([
					"UPDATE `test_table` SET `name` = 'Bobby', `db`.`visits` = 3 WHERE `email` = 'bob@example.com'",
				]);
			});

			it('upsert, should send the same SQL as before v2.7', async () => {
				expect(await manualQueriesOf(upsert)).toEqual([
					"INSERT INTO `test_table`(`name`, `db`.`visits`, `email`) VALUES('Bobby',3,'bob@example.com') ON DUPLICATE KEY UPDATE `name` = 'Bobby', `db`.`visits` = 3",
				]);
			});
		});
	});

	it('executeQuery, should map pairedItem to original item index when a preceding item fails query preparation', async () => {
		const nodeOptions: IDataObject = { nodeVersion: 2.5, queryBatching: 'independently' };

		const pool = createFakePool(fakeConnection);
		const fakeExecuteFunction = {
			getNodeParameter(parameterName: string, itemIndex: number, fallbackValue?: IDataObject) {
				if (parameterName === 'query') {
					return itemIndex === 0 ? '$1' : 'INSERT INTO t VALUES (1)';
				}
				return fallbackValue ?? {};
			},
			getNode() {
				return mySqlMockNode;
			},
			continueOnFail() {
				return true;
			},
			helpers: {
				constructExecutionMetaData: (data: INodeExecutionData[], meta: IDataObject) =>
					data.map((d) => ({ ...d, ...meta })),
			},
		} as unknown as IExecuteFunctions;

		const runQueries = configureQueryRunner.call(fakeExecuteFunction, nodeOptions, pool);

		const inputItems: INodeExecutionData[] = [
			{ json: { a: 1 }, pairedItem: { item: 0, input: undefined } },
			{ json: { b: 2 }, pairedItem: { item: 1, input: undefined } },
		];

		const result = await executeQuery.execute.call(
			fakeExecuteFunction,
			inputItems,
			runQueries,
			nodeOptions,
		);

		// Error from item 0 keeps its original index
		expect(result[0].pairedItem).toEqual({ item: 0 });
		expect(result[0].error).toBeDefined();

		// Successful query came from item 1 — its pairedItem must reference item 1, not 0
		expect(result[1].pairedItem).toEqual({ item: 1 });
	});

	describe('database parameter', () => {
		const table = { __rl: true, value: 'test_table', mode: 'list' };
		const otherDatabase = { __rl: true, mode: 'name', value: 'other_db' };
		const valuesToSend = { values: [{ column: 'id', value: '2' }] };
		const item = (index: number): INodeExecutionData => ({
			json: { id: index },
			pairedItem: { item: index },
		});
		const queriesOf = (runQueries: Mock) =>
			(runQueries.mock.calls[0][0] as Array<{ query: string }>).map(({ query }) => query);

		// Answers one parameter by item index, as a per-item expression does
		const createPerItemContext = (
			nodeParameters: IDataObject,
			name: string,
			valueOf: (itemIndex: number, options?: IGetNodeParameterOptions) => unknown,
			continueBool = false,
		) => {
			const context = createMockExecuteFunction(nodeParameters, mySqlMockNode, continueBool);
			const getNodeParameter = context.getNodeParameter.bind(context) as (
				...args: unknown[]
			) => unknown;
			context.getNodeParameter = ((
				parameterName: string,
				itemIndex: number,
				fallbackValue?: unknown,
				options?: IGetNodeParameterOptions,
			) =>
				parameterName === name
					? valueOf(itemIndex, options)
					: getNodeParameter(
							parameterName,
							itemIndex,
							fallbackValue,
							options,
						)) as IExecuteFunctions['getNodeParameter'];
			return context;
		};

		const createDatabaseExpressionContext = (
			nodeParameters: IDataObject,
			databases: Array<string | undefined>,
			continueBool = false,
		) =>
			createPerItemContext(
				nodeParameters,
				'database',
				(itemIndex, options) =>
					options?.rawExpressions ? '={{ $json.db }}' : databases[itemIndex],
				continueBool,
			);

		it.each([
			{
				operation: deleteTable,
				parameters: { deleteCommand: 'drop' },
				expected: 'DROP TABLE IF EXISTS `other_db`.`test_table`',
			},
			{
				operation: insert,
				parameters: { dataMode: 'defineBelow', valuesToSend },
				expected: 'INSERT   INTO `other_db`.`test_table` (`id`) VALUES (?)',
			},
			{
				operation: select,
				parameters: {},
				expected: 'SELECT * FROM `other_db`.`test_table`',
			},
			{
				operation: update,
				parameters: {
					dataMode: 'defineBelow',
					columnToMatchOn: 'id',
					valuesToSend: { values: [{ column: 'name', value: 'a' }] },
				},
				expected: 'UPDATE `other_db`.`test_table` SET `name` = ? WHERE `id` = ?',
			},
			{
				operation: upsert,
				parameters: { dataMode: 'defineBelow', columnToMatchOn: 'id', valuesToSend },
				expected: 'INSERT INTO `other_db`.`test_table`(`id`) VALUES(?) ON DUPLICATE KEY UPDATE',
			},
		])(
			'should qualify the table with the database: $expected',
			async ({ operation, parameters, expected }) => {
				const nodeParameters: IDataObject = {
					table,
					database: otherDatabase,
					options: {},
					...parameters,
				};
				const runQueries = vi.fn(async () => []);

				await operation.execute.call(
					createMockExecuteFunction(nodeParameters, mySqlMockNode),
					emptyInputItems,
					runQueries,
					{},
					createFakePool(fakeConnection),
				);

				expect(queriesOf(runQueries)).toEqual([expect.stringContaining(expected)]);
			},
		);

		it('deleteTable, should throw when the database is set and the table is empty', async () => {
			const nodeParameters: IDataObject = {
				table: { __rl: true, value: '', mode: 'name' },
				database: otherDatabase,
				deleteCommand: 'truncate',
				options: {},
			};
			const runQueries = vi.fn(async () => []);

			await expect(
				deleteTable.execute.call(
					createMockExecuteFunction(nodeParameters, mySqlMockNode),
					emptyInputItems,
					runQueries,
				),
			).rejects.toThrow('The Table value did not resolve to a name');
			expect(runQueries).not.toHaveBeenCalled();
		});

		describe('insert', () => {
			const insertParameters = (queryBatching: string): IDataObject => ({
				table,
				dataMode: 'defineBelow',
				valuesToSend,
				options: { queryBatching },
			});
			const items = [item(0), item(1), item(2)];
			let pool: Mysql2Pool;

			beforeEach(() => {
				pool = { getConnection: vi.fn() } as unknown as Mysql2Pool;
			});

			// Without Load Rows With LOAD DATA, Insert sends its queries through runQueries only
			afterEach(() => {
				expect(pool.getConnection).not.toHaveBeenCalled();
			});

			it('should insert each item into its own database in independent mode', async () => {
				const nodeParameters = insertParameters('independently');
				const runQueries = vi.fn(async () => []);

				const result = await insert.execute.call(
					createDatabaseExpressionContext(nodeParameters, ['a', undefined, 'c'], true),
					items,
					runQueries,
					nodeParameters.options as IDataObject,
					pool,
				);

				expect(runQueries).toHaveBeenCalledWith([
					{
						query: 'INSERT   INTO `a`.`test_table` (`id`) VALUES (?);',
						values: ['2'],
						itemIndex: 0,
					},
					{
						query: 'INSERT   INTO `c`.`test_table` (`id`) VALUES (?);',
						values: ['2'],
						itemIndex: 2,
					},
				]);
				expect(result).toHaveLength(1);
				expect(result[0].json.message).toBe('The Database value did not resolve to a name');
				expect(result[0].pairedItem).toEqual({ item: 1 });
			});

			it('should return an error item when the database of the first item is empty', async () => {
				const nodeParameters = insertParameters('independently');
				const runQueries = vi.fn(async () => []);

				const result = await insert.execute.call(
					createDatabaseExpressionContext(nodeParameters, [undefined, 'b', 'c'], true),
					items,
					runQueries,
					nodeParameters.options as IDataObject,
					pool,
				);

				expect(runQueries).toHaveBeenCalledWith([
					expect.objectContaining({ query: 'INSERT   INTO `b`.`test_table` (`id`) VALUES (?);' }),
					expect.objectContaining({ query: 'INSERT   INTO `c`.`test_table` (`id`) VALUES (?);' }),
				]);
				expect(result).toHaveLength(1);
				expect(result[0].pairedItem).toEqual({ item: 0 });
			});

			it('should throw in single mode when the database differs between items', async () => {
				const nodeParameters = insertParameters('single');
				const runQueries = vi.fn(async () => []);

				const error = await insert.execute
					.call(
						createDatabaseExpressionContext(nodeParameters, ['a', 'b', 'c']),
						items,
						runQueries,
						nodeParameters.options as IDataObject,
						pool,
					)
					.catch((e: unknown) => e);

				expect(error).toBeInstanceOf(NodeOperationError);
				expect((error as NodeOperationError).message).toBe(
					'The Database or Table value is not the same for all items',
				);
				expect((error as NodeOperationError).context.itemIndex).toBe(1);
				expect(runQueries).not.toHaveBeenCalled();
			});

			it('should tell to turn off LOAD DATA when the database differs between items', async () => {
				const nodeParameters = {
					...insertParameters('independently'),
					options: { queryBatching: 'independently', useLoadData: true },
				};
				const runQueries = vi.fn(async () => []);

				const error = await insert.execute
					.call(
						createDatabaseExpressionContext(nodeParameters, ['a', 'b', 'c']),
						items,
						runQueries,
						nodeParameters.options,
						pool,
					)
					.catch((e: unknown) => e);

				expect(error).toBeInstanceOf(NodeOperationError);
				expect((error as NodeOperationError).message).toBe(
					'The Database or Table value is not the same for all items',
				);
				expect((error as NodeOperationError).description).toBe(
					'Turn off Options > Load Rows With LOAD DATA to insert each item into its own table',
				);
				expect(runQueries).not.toHaveBeenCalled();
			});

			it('should send one INSERT for each item when LOAD DATA is off in independent mode', async () => {
				const nodeParameters = {
					...insertParameters('independently'),
					options: { queryBatching: 'independently', useLoadData: false },
				};
				const runQueries = vi.fn(async () => []);

				await insert.execute.call(
					createMockExecuteFunction(nodeParameters, mySqlMockNode),
					items,
					runQueries,
					nodeParameters.options,
					pool,
				);

				expect(runQueries).toHaveBeenCalledWith(
					items.map((_, itemIndex) => ({
						query: 'INSERT   INTO `test_table` (`id`) VALUES (?);',
						values: ['2'],
						itemIndex,
					})),
				);
			});

			it('should return an error item in single mode when continueOnFail is true', async () => {
				const nodeParameters = insertParameters('single');
				const runQueries = vi.fn(async () => []);

				const result = await insert.execute.call(
					createDatabaseExpressionContext(nodeParameters, ['a', 'b', 'c'], true),
					items,
					runQueries,
					nodeParameters.options as IDataObject,
					pool,
				);

				expect(result).toHaveLength(1);
				expect(result[0].json.message).toBe(
					'The Database or Table value is not the same for all items',
				);
				expect(result[0].pairedItem).toEqual({ item: 1 });
				expect(runQueries).not.toHaveBeenCalled();
			});

			it('should send one query in single mode when every item has the same database', async () => {
				const nodeParameters = insertParameters('single');
				const runQueries = vi.fn(async () => []);

				await insert.execute.call(
					createDatabaseExpressionContext(nodeParameters, ['a', 'a', 'a']),
					items,
					runQueries,
					nodeParameters.options as IDataObject,
					pool,
				);

				expect(queriesOf(runQueries)).toEqual([
					'INSERT   INTO `a`.`test_table` (`id`) VALUES (?),(?),(?)',
				]);
			});

			it('should return an error item in single mode when the database of the first item is empty', async () => {
				const nodeParameters = insertParameters('single');
				const runQueries = vi.fn(async () => []);

				const result = await insert.execute.call(
					createDatabaseExpressionContext(nodeParameters, [undefined, 'b', 'c'], true),
					items,
					runQueries,
					nodeParameters.options as IDataObject,
					pool,
				);

				expect(result).toHaveLength(1);
				expect(result[0].json.message).toBe('The Database value did not resolve to a name');
				expect(result[0].pairedItem).toEqual({ item: 0 });
				expect(runQueries).not.toHaveBeenCalled();
			});

			it.each(['single', 'independently', 'transaction'])(
				'should return error items in %s mode when the table contains a database name',
				async (queryBatching) => {
					const nodeParameters: IDataObject = {
						...insertParameters(queryBatching),
						database: otherDatabase,
						table: { __rl: true, value: 'crm.orders', mode: 'name' },
					};
					const runQueries = vi.fn(async () => []);

					const result = await insert.execute.call(
						createMockExecuteFunction(nodeParameters, mySqlMockNode, true),
						items,
						runQueries,
						nodeParameters.options as IDataObject,
						pool,
					);

					expect(result.map(({ pairedItem }) => pairedItem)).toEqual(
						queryBatching === 'single' ? [{ item: 0 }] : [{ item: 0 }, { item: 1 }, { item: 2 }],
					);
					expect(result[0].json.message).toBe('The Table value already contains a database name');
					expect(runQueries).not.toHaveBeenCalled();
				},
			);

			it('should resolve the table once when the database is not an expression', async () => {
				const nodeParameters = insertParameters('independently');
				const runQueries = vi.fn(async () => []);
				let reads = 0;

				await insert.execute.call(
					createPerItemContext(nodeParameters, 'table', () => `table_${reads++}`),
					items,
					runQueries,
					nodeParameters.options as IDataObject,
					pool,
				);

				expect(queriesOf(runQueries)).toEqual([
					'INSERT   INTO `table_0` (`id`) VALUES (?);',
					'INSERT   INTO `table_0` (`id`) VALUES (?);',
					'INSERT   INTO `table_0` (`id`) VALUES (?);',
				]);
			});

			it('should keep the table of the first item when the database is empty', async () => {
				const nodeParameters = insertParameters('independently');
				const runQueries = vi.fn(async () => []);

				await insert.execute.call(
					createPerItemContext(nodeParameters, 'table', (itemIndex) => `table_${itemIndex}`),
					items,
					runQueries,
					nodeParameters.options as IDataObject,
					pool,
				);

				expect(queriesOf(runQueries)).toEqual([
					'INSERT   INTO `table_0` (`id`) VALUES (?);',
					'INSERT   INTO `table_0` (`id`) VALUES (?);',
					'INSERT   INTO `table_0` (`id`) VALUES (?);',
				]);
			});
		});
	});

	describe('insert, Load Rows With LOAD DATA', () => {
		const table = { __rl: true, value: 'test_table', mode: 'list' };
		const twoItems: INodeExecutionData[] = [
			{ json: { id: 1, name: 'a' }, pairedItem: { item: 0 } },
			{ json: { id: 2 }, pairedItem: { item: 1 } },
		];

		// Reads the data that the LOAD DATA statement streams to the server
		const createLoadDataPool = () => {
			const loads: Array<{ sql: string; data: string }> = [];
			const connection = {
				beginTransaction: vi.fn(),
				commit: vi.fn(),
				rollback: vi.fn(),
				release: vi.fn(),
				destroy: vi.fn(),
				// No BIT column
				execute: vi.fn(async () => [[]]),
				query: vi.fn(
					async (
						options: string | { sql: string; infileStreamFactory: (path: string) => Readable },
					) => {
						// SET has no result
						if (typeof options === 'string') return [[]];
						const data = Buffer.concat(await options.infileStreamFactory('').toArray()).toString();
						loads.push({ sql: options.sql, data });
						return [{ affectedRows: data.split('\n').length - 1, warningStatus: 0 }];
					},
				),
			};
			return { pool: { getConnection: async () => connection } as unknown as Mysql2Pool, loads };
		};

		const runInsert = async (
			nodeParameters: IDataObject,
			items = twoItems,
			continueOnFail = false,
		) => {
			const { pool, loads } = createLoadDataPool();
			const context = createMockExecuteFunction(nodeParameters, mySqlMockNode, continueOnFail);
			context.helpers.copyInputItems = (inputItems: INodeExecutionData[], properties: string[]) =>
				inputItems.map(({ json }) =>
					Object.fromEntries(properties.map((property) => [property, json[property] ?? null])),
				);
			const runQueries = vi.fn(async () => []);

			const result = await insert.execute.call(
				context,
				items,
				runQueries,
				nodeParameters.options as IDataObject,
				pool,
			);

			expect(runQueries).not.toHaveBeenCalled();
			return { result, loads };
		};

		it('should load all items in one statement and ignore the hidden options', async () => {
			const { result, loads } = await runInsert({
				table,
				dataMode: 'autoMapInputData',
				options: {
					useLoadData: true,
					queryBatching: 'transaction',
					priority: 'HIGH_PRIORITY',
					detailedOutput: true,
				},
			});

			expect(loads).toEqual([
				{
					sql: "LOAD DATA LOCAL INFILE 'n8n-items' INTO TABLE `test_table` CHARACTER SET utf8mb4 FIELDS TERMINATED BY X'09' ENCLOSED BY '' ESCAPED BY X'5C' LINES TERMINATED BY X'0A' (`id`, `name`)",
					data: '1\ta\n2\t\\N\n',
				},
			]);
			expect(result).toEqual([
				{ json: { affectedRows: 2, warnings: [] }, pairedItem: [{ item: 0 }, { item: 1 }] },
			]);
		});

		it('should keep an empty Manual value as empty text with Replace Empty Strings with NULL', async () => {
			const { loads } = await runInsert(
				{
					table,
					dataMode: 'defineBelow',
					valuesToSend: {
						values: [
							{ column: 'id', value: '1' },
							{ column: 'name', value: '' },
						],
					},
					options: { useLoadData: true, replaceEmptyStrings: true },
				},
				emptyInputItems,
			);

			expect(loads.map(({ data }) => data)).toEqual(['1\t\n']);
		});

		it('should add IGNORE with Skip on Conflict', async () => {
			const { loads } = await runInsert({
				table,
				dataMode: 'autoMapInputData',
				options: { useLoadData: true, skipOnConflict: true },
			});

			expect(loads[0].sql).toContain("INFILE 'n8n-items' IGNORE INTO");
		});

		it('should send an empty Auto-Map value as NULL with Replace Empty Strings with NULL', async () => {
			const { loads } = await runInsert(
				{
					table,
					dataMode: 'autoMapInputData',
					options: { useLoadData: true, replaceEmptyStrings: true },
				},
				[{ json: { id: 1, name: '' }, pairedItem: { item: 0 } }],
			);

			expect(loads.map(({ data }) => data)).toEqual(['1\t\\N\n']);
		});

		it('should throw when there is no column to load', async () => {
			await expect(
				runInsert(
					{
						table,
						dataMode: 'defineBelow',
						valuesToSend: { values: [] },
						options: { useLoadData: true },
					},
					emptyInputItems,
				),
			).rejects.toThrow('Load Rows With LOAD DATA needs at least one column value');
		});

		it('should return an error item when there is no column to load, with continueOnFail', async () => {
			const { result, loads } = await runInsert(
				{
					table,
					dataMode: 'defineBelow',
					valuesToSend: { values: [] },
					options: { useLoadData: true },
				},
				emptyInputItems,
				true,
			);

			expect(loads).toEqual([]);
			expect(result).toEqual([
				{
					json: expect.objectContaining({
						message: 'Load Rows With LOAD DATA needs at least one column value',
					}),
					pairedItem: [{ item: 0 }],
				},
			]);
		});

		it('should send a Manual Date value as local time, as INSERT does', async () => {
			const { loads } = await runInsert(
				{
					table,
					dataMode: 'defineBelow',
					valuesToSend: {
						values: [
							{ column: 'id', value: 1 },
							{ column: 'created', value: new Date(2024, 4, 6, 9, 8, 9, 7) },
						],
					},
					options: { useLoadData: true },
				},
				emptyInputItems,
			);

			expect(loads.map(({ data }) => data)).toEqual(['1\t2024-05-06 09:08:09.007\n']);
		});
	});
});
