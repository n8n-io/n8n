import mysql2 from 'mysql2/promise';
import type { IDataObject, INode } from 'n8n-workflow';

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

const fakeConnection = {
	format(query: string, values: any[]) {
		return mysql2.format(query, values);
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

	describe('in single query batch mode', () => {
		it('should set paired items correctly', async () => {
			const nodeOptions = { queryBatching: BATCH_MODE.SINGLE, nodeVersion: 2 };
			const pool = createFakePool(fakeConnection);
			const mockExecuteFns = createMockExecuteFunction({}, mySqlMockNode);

			// @ts-expect-error
			pool.query = vi.fn(async () => [
				[[{ finishedAt: '2023-12-30' }], [{ finishedAt: '2023-12-31' }]],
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

		expect(connectionQuerySpy).toBeCalledTimes(2);
		expect(connectionQuerySpy).toBeCalledWith('SELECT * FROM my_table WHERE id = 55');
		expect(connectionQuerySpy).toBeCalledWith('SELECT * FROM my_table WHERE id = 42');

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

		expect(connectionQuerySpy).toBeCalledTimes(2);
		expect(connectionQuerySpy).toBeCalledWith('SELECT * FROM my_table WHERE id = 55');
		expect(connectionQuerySpy).toBeCalledWith('SELECT * FROM my_table WHERE id = 42');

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
});
