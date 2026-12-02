import { NodeTestHarness } from '@nodes-testing/node-test-harness';
import { DateTime, Duration, Interval } from 'luxon';
import { constructExecutionMetaData } from 'n8n-core';
import type {
	GenericValue,
	IDataObject,
	IExecuteFunctions,
	INode,
	INodeProperties,
	INodePropertyCollection,
	INodePropertyOptions,
	WorkflowTestData,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import nock from 'nock';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { googleApiCredentials } from './credentials.fixture';
import { GoogleBigQuery } from '../../../GoogleBigQuery.node';
import { description, execute } from '../../../v2/actions/database/executeQuery.operation';

const namedParameter = (name: string, value: unknown, type?: string): IDataObject =>
	type === undefined
		? { name, value: value as GenericValue }
		: { name, value: value as GenericValue, type };

describe('Test Google BigQuery V2, executeQuery with named parameters', () => {
	nock('https://oauth2.googleapis.com')
		.persist()
		.post('/token')
		.reply(200, { access_token: 'token' });

	nock('https://bigquery.googleapis.com/bigquery')
		.post('/v2/projects/test-project/jobs', {
			configuration: {
				query: {
					queryParameters: [
						{
							name: 'email',
							parameterType: { type: 'STRING' },
							parameterValue: { value: 'test@n8n.io' },
						},
						{
							name: 'name',
							parameterType: { type: 'STRING' },
							parameterValue: { value: 'Test Testerson' },
						},
						{
							name: 'n8n_variable',
							parameterType: { type: 'STRING' },
							parameterValue: { value: '42' },
						},
					],
					query:
						'SELECT * FROM bigquery_node_dev_test_dataset.test_json WHERE email = @email AND name = @name AND n8n_variable = @n8n_variable;',
					useLegacySql: false,
					parameterMode: 'NAMED',
				},
			},
		})
		.reply(200, {
			jobReference: {
				jobId: 'job_123',
			},
			status: {
				state: 'DONE',
			},
		})
		.get('/v2/projects/test-project/queries/job_123')
		.reply(200)
		.get('/v2/projects/test-project/queries/job_123?maxResults=1000&timeoutMs=10000')
		.reply(200, { rows: [], schema: {} });

	new NodeTestHarness().setupTests({
		workflowFiles: ['executeQuery.queryParameters.workflow.json'],
		credentials: { googleApi: googleApiCredentials },
	});
});

describe('Test Google BigQuery V2, executeQuery named parameter types (NODE-5865)', () => {
	const sqlQuery = 'SELECT * FROM dataset.customers WHERE customer_id = @customer_id;';

	const isNodeProperties = (
		option: INodeProperties | INodePropertyOptions | INodePropertyCollection,
	): option is INodeProperties => 'type' in option;

	const isNodePropertyCollection = (
		option: INodeProperties | INodePropertyOptions | INodePropertyCollection,
	): option is INodePropertyCollection => 'values' in option;

	const isNodePropertyOption = (
		option: INodeProperties | INodePropertyOptions | INodePropertyCollection,
	): option is INodePropertyOptions => 'value' in option;

	const createExecuteFunctions = (nodeParameters: IDataObject) => {
		const requestOAuth2 = vi.fn().mockResolvedValue({
			jobReference: { jobId: 'job_123' },
			status: { state: 'DONE' },
		});
		const executeFunctions = mock<IExecuteFunctions>({
			getExecutionCancelSignal: () => undefined,
			getInputData: () => [{ json: {} }],
			getNode: () => mock<INode>({ typeVersion: 2.2 }),
			getNodeParameter: ((name: string, _itemIndex: number, fallbackValue?: unknown) => {
				const resolved = name
					.split('.')
					.reduce<unknown>(
						(acc, key) =>
							acc !== null && typeof acc === 'object' && key in acc
								? (acc as Record<string, unknown>)[key]
								: undefined,
						nodeParameters,
					);
				return resolved ?? fallbackValue;
			}) as IExecuteFunctions['getNodeParameter'],
			evaluateExpression: (expression: string) => expression,
			helpers: mock({ constructExecutionMetaData, requestOAuth2 }),
		});
		return { executeFunctions, requestOAuth2 };
	};

	const runExecuteQuery = async (queryParameters: unknown) => {
		const { executeFunctions, requestOAuth2 } = createExecuteFunctions({
			authentication: 'oAuth2',
			projectId: 'test-project',
			sqlQuery,
			options: { queryParameters: queryParameters as GenericValue },
		});
		await execute.call(executeFunctions);
		return requestOAuth2;
	};

	const expectQuery = (requestOAuth2: Mock, query: IDataObject) =>
		expect(requestOAuth2).toHaveBeenNthCalledWith(
			1,
			'googleBigQueryOAuth2Api',
			expect.objectContaining({
				method: 'POST',
				body: { configuration: { query: { query: sqlQuery, useLegacySql: false, ...query } } },
			}),
		);

	it('should expose a BigQuery type option on named query parameters', () => {
		const optionsProperty = description.find((property) => property.name === 'options');
		const queryParametersProperty = optionsProperty?.options
			?.filter(isNodeProperties)
			.find((option) => option.name === 'queryParameters');
		const namedParametersCollection = queryParametersProperty?.options
			?.filter(isNodePropertyCollection)
			.find((option) => option.name === 'namedParameters');
		const typeProperty = namedParametersCollection?.values.find((field) => field.name === 'type');

		expect(typeProperty?.type).toBe('options');
		expect(typeProperty?.default).toBe('STRING');
		expect(typeProperty?.options?.filter(isNodePropertyOption).map(({ value }) => value)).toEqual([
			'BIGNUMERIC',
			'BOOL',
			'BYTES',
			'DATE',
			'DATETIME',
			'FLOAT64',
			'GEOGRAPHY',
			'INT64',
			'INTERVAL',
			'JSON',
			'NUMERIC',
			'STRING',
			'TIME',
			'TIMESTAMP',
		]);
	});

	const jsDate = new Date('2026-01-15T10:30:45.123Z');
	const luxonDateTime = DateTime.fromISO('2026-01-15T00:30:45.123+02:00', { setZone: true });
	const luxonInterval = Interval.fromDateTimes(DateTime.utc(2026, 1, 1), DateTime.utc(2026, 1, 2));
	const intervalIso = '2026-01-01T00:00:00.000Z/2026-01-02T00:00:00.000Z';

	it.each<{ label: string; value: unknown; type?: string; expected: string | null }>([
		{ label: 'number as INT64', value: 42, type: 'INT64', expected: '42' },
		{ label: 'zero as INT64', value: 0, type: 'INT64', expected: '0' },
		{ label: 'number as FLOAT64', value: 19.99, type: 'FLOAT64', expected: '19.99' },
		{ label: 'false as BOOL', value: false, type: 'BOOL', expected: 'false' },
		{ label: 'empty string as STRING', value: '', type: 'STRING', expected: '' },
		{ label: 'number without type', value: 42, expected: '42' },
		{ label: 'number with empty type', value: 42, type: '', expected: '42' },
		{ label: 'null as typed NULL', value: null, type: 'INT64', expected: null },
		{ label: 'undefined as typed NULL', value: undefined, type: 'INT64', expected: null },

		{ label: 'NUMERIC string', value: '19.99', type: 'NUMERIC', expected: '19.99' },
		{ label: 'BIGNUMERIC string', value: '1234.5678', type: 'BIGNUMERIC', expected: '1234.5678' },
		{ label: 'BYTES string', value: 'aGVsbG8=', type: 'BYTES', expected: 'aGVsbG8=' },
		{ label: 'GEOGRAPHY string', value: 'POINT(1 2)', type: 'GEOGRAPHY', expected: 'POINT(1 2)' },
		{ label: 'INTERVAL string', value: '1-2 3 4:5:6', type: 'INTERVAL', expected: '1-2 3 4:5:6' },
		{ label: 'DATE string', value: '2026-01-15', type: 'DATE', expected: '2026-01-15' },
		{ label: 'TIME string', value: '10:30:45.123456', type: 'TIME', expected: '10:30:45.123456' },
		{
			label: 'zone-less DATETIME string',
			value: '2026-01-15T10:30:45.123456',
			type: 'DATETIME',
			expected: '2026-01-15T10:30:45.123456',
		},
		{
			label: 'TIMESTAMP string with timezone name',
			value: '2026-01-15 10:30:45.123456 America/Los_Angeles',
			type: 'TIMESTAMP',
			expected: '2026-01-15 10:30:45.123456 America/Los_Angeles',
		},
		{
			label: 'TIMESTAMP string with offset',
			value: '2026-01-15T10:30:45.123456+02:00',
			type: 'TIMESTAMP',
			expected: '2026-01-15T10:30:45.123456+02:00',
		},

		{
			label: 'ISO string as DATE',
			value: '2026-01-15T00:30:00.000+02:00',
			type: 'DATE',
			expected: '2026-01-15',
		},
		{
			label: 'ISO string as DATETIME',
			value: '2026-01-15T10:30:45.123+02:00',
			type: 'DATETIME',
			expected: '2026-01-15T10:30:45.123',
		},
		{
			label: 'space-separated ISO string as DATETIME',
			value: '2026-01-15 10:30:45.123+02:00',
			type: 'DATETIME',
			expected: '2026-01-15T10:30:45.123',
		},
		{
			label: 'ISO string with invalid offset as DATETIME',
			value: '2026-01-15T10:30:00+99:00',
			type: 'DATETIME',
			expected: '2026-01-15T10:30:00+99:00',
		},
		{
			label: 'ISO string with invalid time as DATE',
			value: '2026-01-15T99:99:00Z',
			type: 'DATE',
			expected: '2026-01-15T99:99:00Z',
		},
		{
			label: 'ISO string with invalid date as TIME',
			value: '2026-02-30T10:00:00Z',
			type: 'TIME',
			expected: '2026-02-30T10:00:00Z',
		},
		{
			label: 'time with invalid offset as TIME',
			value: '10:30:45+99:00',
			type: 'TIME',
			expected: '10:30:45+99:00',
		},
		{
			label: 'ISO string as TIME',
			value: '2026-01-15T10:30:45.123+02:00',
			type: 'TIME',
			expected: '10:30:45.123',
		},
		{
			label: 'ISO string as JSON',
			value: '2026-01-15T10:30:45.123+02:00',
			type: 'JSON',
			expected: '"2026-01-15T10:30:45.123+02:00"',
		},

		{
			label: 'microsecond ISO string with Z as DATETIME',
			value: '2026-01-15T10:30:45.123456Z',
			type: 'DATETIME',
			expected: '2026-01-15T10:30:45.123456',
		},
		{
			label: 'microsecond ISO string with offset as DATETIME',
			value: '2026-01-15T10:30:45.123456+00:00',
			type: 'DATETIME',
			expected: '2026-01-15T10:30:45.123456',
		},
		{
			label: 'microsecond ISO string as TIME',
			value: '2026-01-15T10:30:45.123456Z',
			type: 'TIME',
			expected: '10:30:45.123456',
		},
		{
			label: 'microsecond zone-less ISO string as TIME',
			value: '2026-01-15T10:30:45.123456',
			type: 'TIME',
			expected: '10:30:45.123456',
		},
		{
			label: 'microsecond time with Z as TIME',
			value: '10:30:45.123456Z',
			type: 'TIME',
			expected: '10:30:45.123456',
		},
		{
			label: 'microsecond time with offset as TIME',
			value: '10:30:45.123456+02:00',
			type: 'TIME',
			expected: '10:30:45.123456',
		},

		{
			label: 'object as JSON',
			value: { customerId: 42, active: true },
			type: 'JSON',
			expected: '{"customerId":42,"active":true}',
		},
		{ label: 'array as JSON', value: ['a', 'b'], type: 'JSON', expected: '["a","b"]' },
		{
			label: 'JSON text as JSON',
			value: '{"customerId":42}',
			type: 'JSON',
			expected: '{"customerId":42}',
		},
		{ label: 'quoted JSON string as JSON', value: '"abc"', type: 'JSON', expected: '"abc"' },
		{ label: 'numeric text as JSON', value: '42', type: 'JSON', expected: '42' },
		{ label: 'plain text as JSON', value: 'hello', type: 'JSON', expected: '"hello"' },
		{ label: 'malformed JSON as JSON', value: '{"a":1', type: 'JSON', expected: '"{\\"a\\":1"' },
		{
			label: 'toJSON returning undefined',
			value: { toJSON: () => undefined },
			type: 'JSON',
			expected: null,
		},

		{ label: 'Buffer as BYTES', value: Buffer.from('hello'), type: 'BYTES', expected: 'aGVsbG8=' },
		{
			label: 'Buffer as JSON',
			value: Buffer.from('hi'),
			type: 'JSON',
			expected: '{"type":"Buffer","data":[104,105]}',
		},

		{ label: 'JS Date as DATE', value: jsDate, type: 'DATE', expected: '2026-01-15' },
		{
			label: 'JS Date as DATETIME',
			value: jsDate,
			type: 'DATETIME',
			expected: '2026-01-15T10:30:45.123',
		},
		{ label: 'JS Date as TIME', value: jsDate, type: 'TIME', expected: '10:30:45.123' },
		{
			label: 'JS Date as TIMESTAMP',
			value: jsDate,
			type: 'TIMESTAMP',
			expected: '2026-01-15T10:30:45.123Z',
		},
		{
			label: 'JS Date as STRING',
			value: jsDate,
			type: 'STRING',
			expected: '2026-01-15T10:30:45.123Z',
		},
		{
			label: 'JS Date as JSON',
			value: jsDate,
			type: 'JSON',
			expected: '"2026-01-15T10:30:45.123Z"',
		},
		{ label: 'invalid JS Date', value: new Date('bad'), type: 'DATE', expected: 'Invalid Date' },

		{ label: 'Luxon DateTime as DATE', value: luxonDateTime, type: 'DATE', expected: '2026-01-15' },
		{
			label: 'Luxon DateTime as DATETIME',
			value: luxonDateTime,
			type: 'DATETIME',
			expected: '2026-01-15T00:30:45.123',
		},
		{
			label: 'Luxon DateTime as TIME',
			value: luxonDateTime,
			type: 'TIME',
			expected: '00:30:45.123',
		},
		{
			label: 'Luxon DateTime as TIMESTAMP',
			value: luxonDateTime,
			type: 'TIMESTAMP',
			expected: '2026-01-15T00:30:45.123+02:00',
		},
		{
			label: 'Luxon DateTime as JSON',
			value: luxonDateTime,
			type: 'JSON',
			expected: '"2026-01-15T00:30:45.123+02:00"',
		},
		{
			label: 'invalid Luxon DateTime',
			value: DateTime.invalid('bad'),
			type: 'JSON',
			expected: 'Invalid DateTime',
		},
		{
			label: 'Luxon Duration as STRING',
			value: Duration.fromObject({ hours: 2 }),
			type: 'STRING',
			expected: 'PT2H',
		},
		{
			label: 'Luxon Duration as JSON',
			value: Duration.fromObject({ hours: 2 }),
			type: 'JSON',
			expected: '"PT2H"',
		},
		{
			label: 'Luxon Interval as STRING',
			value: luxonInterval,
			type: 'STRING',
			expected: intervalIso,
		},
		{
			label: 'Luxon Interval as JSON',
			value: luxonInterval,
			type: 'JSON',
			expected: JSON.stringify(intervalIso),
		},
		{
			label: 'invalid Luxon Interval',
			value: Interval.invalid('bad'),
			type: 'JSON',
			expected: 'Invalid Interval',
		},
	])('should serialize $label', async ({ value, type, expected }) => {
		const requestOAuth2 = await runExecuteQuery({
			namedParameters: [namedParameter('customer_id', value, type)],
		});

		expectQuery(requestOAuth2, {
			parameterMode: 'NAMED',
			queryParameters: [
				{
					name: 'customer_id',
					parameterType: { type: type || 'STRING' },
					parameterValue: { value: expected },
				},
			],
		});
	});

	it.each([
		{ label: 'null queryParameters', queryParameters: null },
		{ label: 'missing namedParameters', queryParameters: {} },
		{ label: 'empty namedParameters array', queryParameters: { namedParameters: [] } },
		{
			label: 'only blank name rows',
			queryParameters: {
				namedParameters: [namedParameter('', '', 'STRING'), namedParameter('   ', 'x', 'INT64')],
			},
		},
	])('should omit queryParameters and parameterMode for $label', async ({ queryParameters }) => {
		expectQuery(await runExecuteQuery(queryParameters), {});
	});

	it('should filter out blank named parameter rows and trim valid names', async () => {
		const requestOAuth2 = await runExecuteQuery({
			namedParameters: [
				namedParameter('', 'ignored', 'STRING'),
				namedParameter('  customer_id  ', 42, ' int64 '),
				namedParameter('   ', 'also ignored', 'INT64'),
			],
		});

		expectQuery(requestOAuth2, {
			parameterMode: 'NAMED',
			queryParameters: [
				{
					name: 'customer_id',
					parameterType: { type: 'INT64' },
					parameterValue: { value: '42' },
				},
			],
		});
	});

	it.each([
		{ label: 'array with default STRING type', value: ['a', 'b'], type: undefined },
		{ label: 'plain object with STRING type', value: { id: 42 }, type: 'STRING' },
		{ label: 'array with INT64 type', value: [1, 2], type: 'INT64' },
	])('should throw NodeOperationError for $label', async ({ value, type }) => {
		await expect(
			runExecuteQuery({ namedParameters: [namedParameter('customer_id', value, type)] }),
		).rejects.toMatchObject({
			name: NodeOperationError.name,
			message: `Array and struct values are not supported for parameter "customer_id" of type "${type ?? 'STRING'}"`,
			description:
				'Select type "JSON" to pass an object or array as a JSON parameter, or convert the value to a string.',
		});
	});

	it('should send typed named parameters through GoogleBigQuery v2.2 node execution', async () => {
		const { executeFunctions, requestOAuth2 } = createExecuteFunctions({
			resource: 'database',
			operation: 'executeQuery',
			authentication: 'oAuth2',
			projectId: 'test-project',
			sqlQuery,
			options: {
				queryParameters: { namedParameters: [namedParameter('customer_id', 42, 'INT64')] },
			},
		});

		await new GoogleBigQuery().getNodeType(2.2).execute?.call(executeFunctions);

		expectQuery(requestOAuth2, {
			parameterMode: 'NAMED',
			queryParameters: [
				{
					name: 'customer_id',
					parameterType: { type: 'INT64' },
					parameterValue: { value: '42' },
				},
			],
		});
	});
});

describe('Test Google BigQuery V2, executeQuery with Luxon expressions through NodeTestHarness (NODE-5865)', () => {
	type CapturedQueryParameter = {
		name: string;
		parameterType: { type: string };
		parameterValue: { value: string | null };
	};
	let capturedQueryParameters: CapturedQueryParameter[] | undefined;

	beforeEach(() => {
		capturedQueryParameters = undefined;

		nock('https://oauth2.googleapis.com')
			.persist()
			.post('/token')
			.reply(200, { access_token: 'token' });

		nock('https://bigquery.googleapis.com/bigquery')
			.post('/v2/projects/test-project-luxon/jobs', (body: IDataObject) => {
				const configuration = body.configuration as {
					query?: { queryParameters?: CapturedQueryParameter[] };
				};
				capturedQueryParameters = configuration?.query?.queryParameters;
				return true;
			})
			.reply(200, {
				jobReference: { jobId: 'job_luxon_123' },
				status: { state: 'DONE' },
			})
			.get('/v2/projects/test-project-luxon/queries/job_luxon_123?maxResults=1000&timeoutMs=10000')
			.reply(200, { rows: [], schema: {} });
	});

	const fixedDateTime =
		'={{ DateTime.fromISO("2026-01-15T12:30:45.123+02:00", { setZone: true }) }}';
	const fixedInterval =
		'={{ Interval.fromDateTimes(DateTime.utc(2026, 1, 1), DateTime.utc(2026, 1, 2)) }}';
	const intervalIso = '2026-01-01T00:00:00.000Z/2026-01-02T00:00:00.000Z';

	const cases: Array<[name: string, value: string, type: string, expected: string | RegExp]> = [
		['today_date', '={{ $today }}', 'DATE', /^\d{4}-\d{2}-\d{2}$/],
		['today_time', '={{ $today }}', 'TIME', '00:00:00.000'],
		['fixed_date', fixedDateTime, 'DATE', '2026-01-15'],
		['fixed_datetime', fixedDateTime, 'DATETIME', '2026-01-15T12:30:45.123'],
		['fixed_time', fixedDateTime, 'TIME', '12:30:45.123'],
		['fixed_timestamp', fixedDateTime, 'TIMESTAMP', '2026-01-15T12:30:45.123+02:00'],
		['fixed_json', fixedDateTime, 'JSON', '"2026-01-15T12:30:45.123+02:00"'],
		['fixed_string', fixedDateTime, 'STRING', '2026-01-15T12:30:45.123+02:00'],
		['interval_json', fixedInterval, 'JSON', JSON.stringify(intervalIso)],
		['interval_string', fixedInterval, 'STRING', intervalIso],
		['duration_json', '={{ Duration.fromObject({ hours: 2, minutes: 30 }) }}', 'JSON', '"PT2H30M"'],
		['micro_datetime', '2026-01-15T10:30:45.123456Z', 'DATETIME', '2026-01-15T10:30:45.123456'],
		['micro_time', '10:30:45.123456+02:00', 'TIME', '10:30:45.123456'],
	];

	const workflowTestData: WorkflowTestData = {
		description: 'formats Luxon expressions after core cleanupParameterData runs',
		input: {
			workflowData: {
				nodes: [
					{
						parameters: {},
						id: 'manual-trigger-luxon',
						name: 'When clicking "Execute Workflow"',
						type: 'n8n-nodes-base.manualTrigger',
						typeVersion: 1,
						position: [360, 340],
					},
					{
						parameters: {
							authentication: 'serviceAccount',
							resource: 'database',
							operation: 'executeQuery',
							projectId: { __rl: true, value: 'test-project-luxon', mode: 'id' },
							sqlQuery: 'SELECT 1;',
							options: {
								queryParameters: {
									namedParameters: cases.map(([name, value, type]) => ({ name, value, type })),
								},
							},
						},
						id: 'bigquery-luxon',
						name: 'Google BigQuery',
						type: 'n8n-nodes-base.googleBigQuery',
						typeVersion: 2.2,
						position: [620, 340],
						credentials: { googleApi: { id: '66', name: 'Google account 5' } },
					},
				],
				connections: {
					'When clicking "Execute Workflow"': {
						main: [[{ node: 'Google BigQuery', type: 'main', index: 0 }]],
					},
				},
			},
		},
		output: {
			nodeData: {
				'Google BigQuery': [[]],
			},
		},
	};

	new NodeTestHarness().setupTest(workflowTestData, {
		credentials: { googleApi: googleApiCredentials },
		customAssertions: () => {
			expect(capturedQueryParameters).toEqual(
				cases.map(([name, , type, expected]) => ({
					name,
					parameterType: { type },
					parameterValue: {
						value: typeof expected === 'string' ? expected : expect.stringMatching(expected),
					},
				})),
			);
		},
	});
});
