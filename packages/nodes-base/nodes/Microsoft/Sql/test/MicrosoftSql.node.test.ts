import { mock } from 'vitest-mock-extended';
import mssqlDefault from 'mssql';
import type * as mssql from 'mssql';
import { constructExecutionMetaData, returnJsonArray } from 'n8n-core';
import {
	ExpressionError,
	NodeOperationError,
	type ICredentialsDecrypted,
	type ICredentialTestFunctions,
	type IExecuteFunctions,
} from 'n8n-workflow';

import { configurePool } from '../GenericFunctions';
import { MicrosoftSql } from '../MicrosoftSql.node';
import type { MockedClass } from 'vitest';

vi.mock('mssql');

function getMockedExecuteFunctions(overrides: Partial<IExecuteFunctions> = {}) {
	return mock<IExecuteFunctions>({
		getCredentials: vi.fn().mockResolvedValue({
			server: 'localhost',
			database: 'testdb',
			user: 'testuser',
			password: 'testpass',
			port: 1433,
			tls: false,
			allowUnauthorizedCerts: true,
			tdsVersion: '7_4',
			connectTimeout: 1000,
			requestTimeout: 10000,
		}),
		getInputData: vi.fn().mockReturnValue([{ json: {} }]),
		getNode: vi.fn().mockReturnValue({ typeVersion: 1.1, parameters: {} }),
		continueOnFail: vi.fn().mockReturnValue(true),
		helpers: {
			constructExecutionMetaData,
			returnJsonArray,
		},
		evaluateExpression: vi.fn((_val) => _val),
		...overrides,
	});
}

describe('MicrosoftSql Node', () => {
	let mockedConnectionPool: MockedClass<typeof mssql.ConnectionPool>;

	beforeEach(() => {
		mockedConnectionPool = mssqlDefault.ConnectionPool as MockedClass<typeof mssql.ConnectionPool>;
	});

	test('converts numeric credential strings in the pool configuration', () => {
		configurePool({ port: '1433', connectTimeout: '1000', requestTimeout: '10000' });

		expect(mockedConnectionPool).toHaveBeenLastCalledWith(
			expect.objectContaining({
				port: 1433,
				connectionTimeout: 1000,
				requestTimeout: 10000,
			}),
		);
	});

	test('preserves driver defaults for empty numeric credentials', () => {
		configurePool({ port: undefined, connectTimeout: '', requestTimeout: null });

		expect(mockedConnectionPool).toHaveBeenLastCalledWith(
			expect.objectContaining({
				port: undefined,
				connectionTimeout: undefined,
				requestTimeout: undefined,
			}),
		);
	});

	test('handles connection error with continueOnFail', async () => {
		const fakeError = new Error('Connection failed');
		mockedConnectionPool.mockImplementation(function () {
			return mock<mssql.ConnectionPool>({
				connect: vi.fn().mockRejectedValue(fakeError),
				close: vi.fn(),
			});
		});

		const node = new MicrosoftSql();
		const context = getMockedExecuteFunctions();
		const result = await node.execute.call(context);

		expect(result).toEqual([[{ json: { error: 'Connection failed' }, pairedItem: [{ item: 0 }] }]]);
	});

	test('throws a connection error as a node error with the driver code and cause', async () => {
		const message = 'Failed to connect to db.example:1433 - Could not connect (sequence)';
		const driverError = Object.assign(new Error(message), {
			code: 'ESOCKET',
			originalError: new Error(message, {
				cause: new AggregateError([new Error('connect ECONNREFUSED 10.0.0.5:1433')]),
			}),
		});
		const close = vi.fn();
		mockedConnectionPool.mockImplementation(function () {
			return mock<mssql.ConnectionPool>({
				connect: vi.fn().mockRejectedValue(driverError),
				close,
			});
		});

		const node = new MicrosoftSql();
		const context = getMockedExecuteFunctions({ continueOnFail: vi.fn().mockReturnValue(false) });
		const error: unknown = await node.execute.call(context).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(NodeOperationError);
		expect(error).toMatchObject({
			message,
			description: 'Error code: ESOCKET. Cause: connect ECONNREFUSED 10.0.0.5:1433',
		});
		expect(close).toHaveBeenCalled();
	});

	test('credential test shows the driver code and cause of a failed connection', async () => {
		const message = 'Failed to connect to db.example:1433 - Could not connect (sequence)';
		const driverError = Object.assign(new Error(message), {
			code: 'ESOCKET',
			originalError: new Error(message, {
				cause: new AggregateError([new Error('connect ECONNREFUSED 10.0.0.5:1433')]),
			}),
		});
		mockedConnectionPool.mockImplementation(function () {
			return mock<mssql.ConnectionPool>({ connect: vi.fn().mockRejectedValue(driverError) });
		});

		const result = await new MicrosoftSql().methods.credentialTest.microsoftSqlConnectionTest.call(
			mock<ICredentialTestFunctions>(),
			mock<ICredentialsDecrypted>({ data: {} }),
		);

		expect(result).toEqual({
			status: 'Error',
			message: `${message}. Error code: ESOCKET. Cause: connect ECONNREFUSED 10.0.0.5:1433`,
		});
	});

	test.each([
		[
			'a login failure',
			Object.assign(new Error("Login failed for user 'sa'."), { code: 'ELOGIN' }),
			"Login failed for user 'sa'. Error code: ELOGIN",
		],
		['an error without driver details', new Error('Connection failed'), 'Connection failed'],
	])('credential test message for %s', async (_, error, expected) => {
		mockedConnectionPool.mockImplementation(function () {
			return mock<mssql.ConnectionPool>({ connect: vi.fn().mockRejectedValue(error) });
		});

		const result = await new MicrosoftSql().methods.credentialTest.microsoftSqlConnectionTest.call(
			mock<ICredentialTestFunctions>(),
			mock<ICredentialsDecrypted>({ data: {} }),
		);

		expect(result).toEqual({ status: 'Error', message: expected });
	});

	test('executes query on happy path', async () => {
		const queryResult = { recordsets: [[{ value: 1 }]] };
		const mockRequest = { query: vi.fn().mockResolvedValue(queryResult) };
		const mockPool = mock<mssql.ConnectionPool>({
			connect: vi.fn().mockResolvedValue(undefined),
			close: vi.fn(),
			request: vi.fn().mockReturnValue(mockRequest),
		});

		mockedConnectionPool.mockImplementation(function () {
			return mockPool;
		});

		const node = new MicrosoftSql();
		const context = getMockedExecuteFunctions({
			getNodeParameter: vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'operation') return 'executeQuery';
				if (paramName === 'query') return 'SELECT 1 AS value';
				if (paramName === 'options.queryReplacement') return '';
				return undefined;
			}),
		});
		const result = await node.execute.call(context);

		expect(result).toEqual([[{ json: { value: 1 }, pairedItem: [{ item: 0 }] }]]);
		expect(mockRequest.query).toHaveBeenCalledWith('SELECT 1 AS value');
		expect(mockPool.close).toHaveBeenCalled();
	});

	test('correctly resolves expressions (does not remove $ characters)', async () => {
		const queryResult = { recordsets: [[{ value: 1 }]] };
		const mockRequest = { query: vi.fn().mockResolvedValue(queryResult) };
		const mockPool = mock<mssql.ConnectionPool>({
			connect: vi.fn().mockResolvedValue(undefined),
			close: vi.fn(),
			request: vi.fn().mockReturnValue(mockRequest),
		});

		mockedConnectionPool.mockImplementation(function () {
			return mockPool;
		});

		const node = new MicrosoftSql();
		const context = getMockedExecuteFunctions({
			getNodeParameter: vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'operation') return 'executeQuery';
				if (paramName === 'query') return "SELECT '{{ '$$$' }}'";
				if (paramName === 'options.queryReplacement') return '';
				return undefined;
			}),
		});
		context.evaluateExpression.mockReturnValue('$$$');

		await node.execute.call(context);

		expect(mockRequest.query).toHaveBeenCalledWith("SELECT '$$$'");
	});

	test.each([
		{ typeVersion: 1.3, expected: "SELECT '{{ $json.b }}$$', 'b'" },
		{ typeVersion: 1.2, expected: "SELECT 'b$$', '{{ $json.b }}'" },
		{ typeVersion: 1, expected: "SELECT 'b$$', '{{ $json.b }}'" },
	])(
		'resolves each expression once for version $typeVersion',
		async ({ typeVersion, expected }) => {
			const mockRequest = { query: vi.fn().mockResolvedValue({ recordsets: [[]] }) };
			mockedConnectionPool.mockImplementation(function () {
				return mock<mssql.ConnectionPool>({
					connect: vi.fn().mockResolvedValue(undefined),
					close: vi.fn(),
					request: vi.fn().mockReturnValue(mockRequest),
				});
			});
			const values: Record<string, string> = {
				'{{ $json.a }}': '{{ $json.b }}$$',
				'{{ $json.b }}': 'b',
			};
			const context = getMockedExecuteFunctions({
				getNode: vi.fn().mockReturnValue({ typeVersion, parameters: {} }),
				getNodeParameter: vi.fn().mockImplementation((paramName: string) => {
					if (paramName === 'operation') return 'executeQuery';
					if (paramName === 'query') return "SELECT '{{ $json.a }}', '{{ $json.b }}'";
					if (paramName === 'options.queryReplacement') return '';
					return undefined;
				}),
				evaluateExpression: vi.fn((expression: string) => values[expression]),
			});

			await new MicrosoftSql().execute.call(context);

			expect(mockRequest.query).toHaveBeenCalledWith(expected);
		},
	);

	test.each([
		{
			label: 'comma-separated string',
			rawQueryReplacement: '5, Alice',
			evaluatedQueryReplacement: '5, Alice',
			query: 'SELECT * FROM users WHERE id = $1 AND name = $2',
			expectedQuery: 'SELECT * FROM users WHERE id = @p1 AND name = @p2',
			expectedInputs: [
				['p1', '5'],
				['p2', 'Alice'],
			] as Array<[string, unknown]>,
		},
		{
			label: 'array of strings',
			rawQueryReplacement: undefined,
			evaluatedQueryReplacement: ['5', 'Alice'],
			query: 'SELECT * FROM users WHERE id = $1 AND name = $2',
			expectedQuery: 'SELECT * FROM users WHERE id = @p1 AND name = @p2',
			expectedInputs: [
				['p1', '5'],
				['p2', 'Alice'],
			] as Array<[string, unknown]>,
		},
		{
			label: 'single number',
			rawQueryReplacement: undefined,
			evaluatedQueryReplacement: 42,
			query: 'SELECT * FROM users WHERE id = $1',
			expectedQuery: 'SELECT * FROM users WHERE id = @p1',
			expectedInputs: [['p1', 42]] as Array<[string, unknown]>,
		},
		{
			label: 'single boolean',
			rawQueryReplacement: undefined,
			evaluatedQueryReplacement: true,
			query: 'SELECT * FROM users WHERE active = $1',
			expectedQuery: 'SELECT * FROM users WHERE active = @p1',
			expectedInputs: [['p1', true]] as Array<[string, unknown]>,
		},
		{
			label: 'undefined',
			rawQueryReplacement: undefined,
			evaluatedQueryReplacement: undefined,
			query: 'SELECT * FROM users WHERE id = $1',
			expectedQuery: 'SELECT * FROM users WHERE id = @p1',
			expectedInputs: [['p1', null]] as Array<[string, unknown]>,
		},
	])(
		'executes query with parameters supplied as $label',
		async ({
			query,
			rawQueryReplacement,
			evaluatedQueryReplacement,
			expectedQuery,
			expectedInputs,
		}) => {
			const queryResult = { recordsets: [[{ id: 1 }]] };
			const mockRequest = {
				query: vi.fn().mockResolvedValue(queryResult),
				input: vi.fn(),
			};
			const mockPool = mock<mssql.ConnectionPool>({
				connect: vi.fn().mockResolvedValue(undefined),
				close: vi.fn(),
				request: vi.fn().mockReturnValue(mockRequest),
			});

			mockedConnectionPool.mockImplementation(function () {
				return mockPool;
			});

			const node = new MicrosoftSql();
			const context = getMockedExecuteFunctions({
				getNode: vi.fn().mockReturnValue({
					typeVersion: 1.1,
					parameters: { options: { queryReplacement: rawQueryReplacement } },
				}),
				getNodeParameter: vi.fn().mockImplementation((paramName: string) => {
					if (paramName === 'operation') return 'executeQuery';
					if (paramName === 'query') return query;
					if (paramName === 'options.queryReplacement') return evaluatedQueryReplacement;
					return undefined;
				}),
			});
			await node.execute.call(context);

			expect(mockRequest.query).toHaveBeenCalledWith(expectedQuery);
			for (const [param, value] of expectedInputs) {
				expect(mockRequest.input).toHaveBeenCalledWith(param, value);
			}
		},
	);

	test('keeps a resolved value out of another parameter slot', async () => {
		const queryResult = { recordsets: [[{ id: 1 }]] };
		const mockRequest = { query: vi.fn().mockResolvedValue(queryResult), input: vi.fn() };
		const mockPool = mock<mssql.ConnectionPool>({
			connect: vi.fn().mockResolvedValue(undefined),
			close: vi.fn(),
			request: vi.fn().mockReturnValue(mockRequest),
		});

		mockedConnectionPool.mockImplementation(function () {
			return mockPool;
		});

		const node = new MicrosoftSql();
		const context = getMockedExecuteFunctions({
			getNode: vi.fn().mockReturnValue({
				typeVersion: 1.1,
				parameters: { options: { queryReplacement: '={{ $json.name }},Springfield' } },
			}),
			getNodeParameter: vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'operation') return 'executeQuery';
				if (paramName === 'query') return 'UPDATE users SET city = $2 WHERE name = $1';
				if (paramName === 'options.queryReplacement') return 'Doe, Jane,Springfield';
				return undefined;
			}),
		});
		context.evaluateExpression.mockImplementation((expr: string) =>
			expr === '{{ $json.name }}' ? 'Doe, Jane' : expr,
		);

		await node.execute.call(context);

		expect(mockRequest.query).toHaveBeenCalledWith('UPDATE users SET city = @p2 WHERE name = @p1');
		expect(mockRequest.input).toHaveBeenCalledWith('p1', 'Doe, Jane');
		expect(mockRequest.input).toHaveBeenCalledWith('p2', 'Springfield');
	});

	test('rejects a query referencing more placeholders than query parameters are set', async () => {
		const mockRequest = { query: vi.fn(), input: vi.fn() };
		const mockPool = mock<mssql.ConnectionPool>({
			connect: vi.fn().mockResolvedValue(undefined),
			close: vi.fn(),
			request: vi.fn().mockReturnValue(mockRequest),
		});
		mockedConnectionPool.mockImplementation(function () {
			return mockPool;
		});

		const node = new MicrosoftSql();
		const context = getMockedExecuteFunctions({
			continueOnFail: vi.fn().mockReturnValue(false),
			getNode: vi.fn().mockReturnValue({
				typeVersion: 1.1,
				parameters: { options: { queryReplacement: "={{ [$json.a, $json.b].join(',') }}" } },
			}),
			getNodeParameter: vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'operation') return 'executeQuery';
				if (paramName === 'query') return 'SELECT * FROM users WHERE name = $1 OR id = $2';
				if (paramName === 'options.queryReplacement') return 'a,2';
				return undefined;
			}),
		});
		context.evaluateExpression.mockImplementation(() => 'a,2');

		await expect(node.execute.call(context)).rejects.toThrow(
			'The query references $2, but only 1 query parameter(s) are set',
		);
		expect(mockRequest.query).not.toHaveBeenCalled();
	});

	test.each([
		{ operation: 'executeQuery', typeVersion: 1.1 },
		{ operation: 'executeQuery', typeVersion: 1 },
		{ operation: 'delete', typeVersion: 1.1 },
	])(
		'throws a query error from $operation on v$typeVersion as a node error',
		async ({ operation, typeVersion }) => {
			const driverError = Object.assign(new Error("Invalid object name 'TableExists'."), {
				name: 'RequestError',
				code: 'EREQUEST',
			});
			const close = vi.fn();
			const mockRequest = { query: vi.fn().mockRejectedValue(driverError), input: vi.fn() };
			mockedConnectionPool.mockImplementation(function () {
				return mock<mssql.ConnectionPool>({
					connect: vi.fn().mockResolvedValue(undefined),
					close,
					request: vi.fn().mockReturnValue(mockRequest),
				});
			});

			const node = new MicrosoftSql();
			const context = getMockedExecuteFunctions({
				continueOnFail: vi.fn().mockReturnValue(false),
				getNode: vi.fn().mockReturnValue({ typeVersion, parameters: {} }),
				getNodeParameter: vi.fn().mockImplementation((paramName: string) => {
					if (paramName === 'operation') return operation;
					if (paramName === 'query') return 'SELECT * FROM users';
					if (paramName === 'table') return 'users';
					if (paramName === 'deleteKey') return 'id';
					return undefined;
				}),
			});
			const error: unknown = await node.execute.call(context).catch((e: unknown) => e);

			expect(error).toBeInstanceOf(NodeOperationError);
			expect(error).toMatchObject({ message: "Invalid object name 'TableExists'." });
			expect(close).toHaveBeenCalled();
		},
	);

	test('rethrows an expression error unchanged', async () => {
		const expressionError = new ExpressionError('Paired item data is unavailable', {
			functionality: 'pairedItem',
			itemIndex: 0,
		});
		mockedConnectionPool.mockImplementation(function () {
			return mock<mssql.ConnectionPool>({
				connect: vi.fn().mockResolvedValue(undefined),
				close: vi.fn(),
			});
		});
		const context = getMockedExecuteFunctions({
			continueOnFail: vi.fn().mockReturnValue(false),
			getNode: vi.fn().mockReturnValue({ typeVersion: 1.1, parameters: {} }),
			getNodeParameter: vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'operation') return 'executeQuery';
				throw expressionError;
			}),
		});

		const error: unknown = await new MicrosoftSql().execute.call(context).catch((e: unknown) => e);

		expect(error).toBe(expressionError);
		expect(expressionError).toMatchObject({
			functionality: 'pairedItem',
			context: { itemIndex: 0 },
		});
	});

	test('does not mistake a dollar amount inside a quoted string for a placeholder', async () => {
		const mockRequest = { query: vi.fn().mockResolvedValue({ recordsets: [[]] }), input: vi.fn() };
		const mockPool = mock<mssql.ConnectionPool>({
			connect: vi.fn().mockResolvedValue(undefined),
			close: vi.fn(),
			request: vi.fn().mockReturnValue(mockRequest),
		});
		mockedConnectionPool.mockImplementation(function () {
			return mockPool;
		});

		const node = new MicrosoftSql();
		const context = getMockedExecuteFunctions({
			getNode: vi.fn().mockReturnValue({
				typeVersion: 1.1,
				parameters: { options: { queryReplacement: '=1' } },
			}),
			getNodeParameter: vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'operation') return 'executeQuery';
				if (paramName === 'query') {
					return "SELECT * FROM products WHERE id = $1 AND note = 'Price: $500'";
				}
				if (paramName === 'options.queryReplacement') return '1';
				return undefined;
			}),
		});
		context.evaluateExpression.mockImplementation(() => '1');

		await node.execute.call(context);

		expect(mockRequest.query).toHaveBeenCalledWith(
			"SELECT * FROM products WHERE id = @p1 AND note = 'Price: $500'",
		);
	});

	describe('executeQuery on typeVersion 1', () => {
		const getV1MockedExecuteFunctions = (overrides: Partial<IExecuteFunctions> = {}) =>
			getMockedExecuteFunctions({
				getNode: vi.fn().mockReturnValue({ typeVersion: 1, parameters: {} }),
				...overrides,
			});

		test('leaves the query byte-identical when no query parameters are set', async () => {
			const queryResult = { recordsets: [[{ value: 1 }]] };
			const mockRequest = { query: vi.fn().mockResolvedValue(queryResult), input: vi.fn() };
			const mockPool = mock<mssql.ConnectionPool>({
				connect: vi.fn().mockResolvedValue(undefined),
				close: vi.fn(),
				request: vi.fn().mockReturnValue(mockRequest),
			});

			mockedConnectionPool.mockImplementation(function () {
				return mockPool;
			});

			const node = new MicrosoftSql();
			const context = getV1MockedExecuteFunctions({
				getNodeParameter: vi.fn().mockImplementation((paramName: string) => {
					if (paramName === 'operation') return 'executeQuery';
					if (paramName === 'query') return 'SELECT * FROM product WHERE quantity > 100';
					if (paramName === 'options.queryReplacement') return '';
					return undefined;
				}),
			});

			await node.execute.call(context);

			expect(mockRequest.query).toHaveBeenCalledWith('SELECT * FROM product WHERE quantity > 100');
			expect(mockRequest.input).not.toHaveBeenCalled();
		});

		test('rejects a query that references a placeholder with no query parameters set at all', async () => {
			const mockRequest = { query: vi.fn(), input: vi.fn() };
			const mockPool = mock<mssql.ConnectionPool>({
				connect: vi.fn().mockResolvedValue(undefined),
				close: vi.fn(),
				request: vi.fn().mockReturnValue(mockRequest),
			});
			mockedConnectionPool.mockImplementation(function () {
				return mockPool;
			});

			const node = new MicrosoftSql();
			const context = getV1MockedExecuteFunctions({
				continueOnFail: vi.fn().mockReturnValue(false),
				getNodeParameter: vi.fn().mockImplementation((paramName: string) => {
					if (paramName === 'operation') return 'executeQuery';
					if (paramName === 'query') return 'SELECT * FROM product WHERE id = $1';
					if (paramName === 'options.queryReplacement') return '';
					return undefined;
				}),
			});

			await expect(node.execute.call(context)).rejects.toThrow(
				'The query references $1, but only 0 query parameter(s) are set',
			);
			expect(mockRequest.query).not.toHaveBeenCalled();
		});

		test('binds query parameters instead of interpolating them into the query text', async () => {
			const queryResult = { recordsets: [[{ id: 1 }]] };
			const mockRequest = { query: vi.fn().mockResolvedValue(queryResult), input: vi.fn() };
			const mockPool = mock<mssql.ConnectionPool>({
				connect: vi.fn().mockResolvedValue(undefined),
				close: vi.fn(),
				request: vi.fn().mockReturnValue(mockRequest),
			});

			mockedConnectionPool.mockImplementation(function () {
				return mockPool;
			});

			const node = new MicrosoftSql();
			const context = getV1MockedExecuteFunctions({
				getNode: vi.fn().mockReturnValue({
					typeVersion: 1,
					parameters: { options: { queryReplacement: "note' OR '1'='1" } },
				}),
				getNodeParameter: vi.fn().mockImplementation((paramName: string) => {
					if (paramName === 'operation') return 'executeQuery';
					if (paramName === 'query') return 'SELECT id, note FROM probe WHERE note = $1';
					if (paramName === 'options.queryReplacement') {
						return "note' OR '1'='1";
					}
					return undefined;
				}),
			});

			await node.execute.call(context);

			expect(mockRequest.query).toHaveBeenCalledWith('SELECT id, note FROM probe WHERE note = @p1');
			expect(mockRequest.input).toHaveBeenCalledWith('p1', "note' OR '1'='1");
		});

		test('does not mangle $ characters from a resolved expression', async () => {
			const queryResult = { recordsets: [[{ value: 1 }]] };
			const mockRequest = { query: vi.fn().mockResolvedValue(queryResult), input: vi.fn() };
			const mockPool = mock<mssql.ConnectionPool>({
				connect: vi.fn().mockResolvedValue(undefined),
				close: vi.fn(),
				request: vi.fn().mockReturnValue(mockRequest),
			});

			mockedConnectionPool.mockImplementation(function () {
				return mockPool;
			});

			const node = new MicrosoftSql();
			const context = getV1MockedExecuteFunctions({
				getNodeParameter: vi.fn().mockImplementation((paramName: string) => {
					if (paramName === 'operation') return 'executeQuery';
					if (paramName === 'query') return "SELECT '{{ '$$$' }}'";
					if (paramName === 'options.queryReplacement') return '';
					return undefined;
				}),
			});
			context.evaluateExpression.mockReturnValue('$$$');

			await node.execute.call(context);

			expect(mockRequest.query).toHaveBeenCalledWith("SELECT '$$$'");
		});
	});

	describe('delete operation parameter validation', () => {
		const buildPoolMock = () => {
			const mockRequest = {
				query: vi.fn().mockResolvedValue({ rowsAffected: [1] }),
				input: vi.fn(),
			};
			const mockPool = mock<mssql.ConnectionPool>({
				connect: vi.fn().mockResolvedValue(undefined),
				close: vi.fn(),
				request: vi.fn().mockReturnValue(mockRequest),
			});
			return mockPool;
		};

		it('should not alter shared object state when delete parameters contain reserved tokens', async () => {
			const protoKeysBefore = Object.getOwnPropertyNames(Object.prototype);

			mockedConnectionPool.mockImplementation(function () {
				return buildPoolMock();
			});
			const node = new MicrosoftSql();

			for (const reserved of ['__proto__', 'constructor', 'prototype']) {
				const context = getMockedExecuteFunctions({
					getInputData: vi.fn().mockReturnValue([{ json: { id: 1 }, pairedItem: { item: 0 } }]),
					getNodeParameter: vi.fn().mockImplementation((paramName: string) => {
						if (paramName === 'operation') return 'delete';
						if (paramName === 'table') return reserved;
						if (paramName === 'deleteKey') return 'id';
						return undefined;
					}),
					continueOnFail: vi.fn().mockReturnValue(false),
				});
				await node.execute.call(context);
			}

			expect(Object.getOwnPropertyNames(Object.prototype)).toEqual(protoKeysBefore);
		});
	});
});
