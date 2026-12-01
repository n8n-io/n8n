import { NodeTestHarness } from '@nodes-testing/node-test-harness';
import { DateTime, Duration, Interval } from 'luxon';
import { constructExecutionMetaData } from 'n8n-core';
import type {
	GenericValue,
	IDataObject,
	IExecuteFunctions,
	INode,
	INodeParameters,
	INodeProperties,
	INodePropertyCollection,
	INodePropertyOptions,
	WorkflowTestData,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import nock from 'nock';
import { mock } from 'vitest-mock-extended';

import { googleApiCredentials } from './credentials.fixture';
import { GoogleBigQuery } from '../../../GoogleBigQuery.node';
import { description, execute } from '../../../v2/actions/database/executeQuery.operation';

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
	const isNodeProperties = (
		option: INodeProperties | INodePropertyOptions | INodePropertyCollection,
	): option is INodeProperties => 'type' in option;

	const isNodePropertyCollection = (
		option: INodeProperties | INodePropertyOptions | INodePropertyCollection,
	): option is INodePropertyCollection => 'values' in option;

	const isNodePropertyOption = (
		option: INodeProperties | INodePropertyOptions | INodePropertyCollection,
	): option is INodePropertyOptions => 'value' in option;

	const namedParameter = (name: string, value: unknown, type?: string): IDataObject =>
		type === undefined
			? { name, value: value as GenericValue }
			: { name, value: value as GenericValue, type };

	const runExecuteQueryWithOptions = async (
		queryParameters: unknown,
		sqlQuery = 'SELECT * FROM dataset.customers WHERE customer_id = @customer_id;',
	) => {
		const nodeParameters: IDataObject = {
			authentication: 'oAuth2',
			projectId: 'test-project',
			sqlQuery,
			options: {
				queryParameters: queryParameters as GenericValue,
			},
		};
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

		await execute.call(executeFunctions);

		return requestOAuth2;
	};

	const runExecuteQuery = async (
		namedParameters: IDataObject[],
		sqlQuery = 'SELECT * FROM dataset.customers WHERE customer_id = @customer_id;',
	) => await runExecuteQueryWithOptions({ namedParameters }, sqlQuery);

	it('should send plain string named parameters with STRING type', async () => {
		const requestOAuth2 = await runExecuteQuery(
			[namedParameter('email', 'test@n8n.io')],
			'SELECT * FROM dataset.customers WHERE email = @email;',
		);

		expect(requestOAuth2).toHaveBeenNthCalledWith(
			1,
			'googleBigQueryOAuth2Api',
			expect.objectContaining({
				method: 'POST',
				body: {
					configuration: {
						query: {
							query: 'SELECT * FROM dataset.customers WHERE email = @email;',
							useLegacySql: false,
							parameterMode: 'NAMED',
							queryParameters: [
								{
									name: 'email',
									parameterType: { type: 'STRING' },
									parameterValue: { value: 'test@n8n.io' },
								},
							],
						},
					},
				},
			}),
		);
	});

	// NODE-5865: Execute Query hardcodes every named parameter to STRING and leaves values unstringified.
	it.each([
		{ paramName: 'customer_id', paramValue: 42, paramType: 'INT64', expectedValue: '42' },
		{ paramName: 'price', paramValue: 19.99, paramType: 'FLOAT64', expectedValue: '19.99' },
		{ paramName: 'amount', paramValue: '19.99', paramType: 'NUMERIC', expectedValue: '19.99' },
		{ paramName: 'is_active', paramValue: true, paramType: 'BOOL', expectedValue: 'true' },
		{
			paramName: 'event_date',
			paramValue: '2026-01-15',
			paramType: 'DATE',
			expectedValue: '2026-01-15',
		},
		{
			paramName: 'created_at',
			paramValue: '2026-01-15T10:30:00Z',
			paramType: 'TIMESTAMP',
			expectedValue: '2026-01-15T10:30:00Z',
		},
		{
			paramName: 'total_balance',
			paramValue: '12345678901234567890.123456789',
			paramType: 'BIGNUMERIC',
			expectedValue: '12345678901234567890.123456789',
		},
		{
			paramName: 'event_datetime',
			paramValue: '2026-01-15 10:30:00',
			paramType: 'DATETIME',
			expectedValue: '2026-01-15 10:30:00',
		},
		{
			paramName: 'event_time',
			paramValue: '10:30:00',
			paramType: 'TIME',
			expectedValue: '10:30:00',
		},
		{
			paramName: 'raw_bytes',
			paramValue: 'aGVsbG8=',
			paramType: 'BYTES',
			expectedValue: 'aGVsbG8=',
		},
		{
			paramName: 'location',
			paramValue: 'POINT(-122.335503 47.625536)',
			paramType: 'GEOGRAPHY',
			expectedValue: 'POINT(-122.335503 47.625536)',
		},
		{
			paramName: 'duration',
			paramValue: '1-2 3 4:5:6.789',
			paramType: 'INTERVAL',
			expectedValue: '1-2 3 4:5:6.789',
		},
		{
			paramName: 'payload',
			paramValue: { customerId: 42, active: true },
			paramType: 'JSON',
			expectedValue: '{"customerId":42,"active":true}',
		},
		{
			paramName: 'ids',
			paramValue: ['a', 'b'],
			paramType: 'JSON',
			expectedValue: '["a","b"]',
		},
	])(
		'should send $paramType parameterType and stringified parameterValue for $paramName',
		async ({ paramName, paramValue, paramType, expectedValue }) => {
			const sqlQuery = `SELECT * FROM dataset.customers WHERE ${paramName} = @${paramName};`;
			const requestOAuth2 = await runExecuteQuery(
				[namedParameter(paramName, paramValue, paramType)],
				sqlQuery,
			);

			expect(requestOAuth2).toHaveBeenNthCalledWith(
				1,
				'googleBigQueryOAuth2Api',
				expect.objectContaining({
					method: 'POST',
					body: {
						configuration: {
							query: {
								query: sqlQuery,
								useLegacySql: false,
								parameterMode: 'NAMED',
								queryParameters: [
									{
										name: paramName,
										parameterType: { type: paramType },
										parameterValue: { value: expectedValue },
									},
								],
							},
						},
					},
				}),
			);
		},
	);

	it('should stringify non-string values when parameter type defaults to STRING', async () => {
		// NODE-5865: Keep STRING as the default when type is omitted and serialize the value as a string.
		const requestOAuth2 = await runExecuteQuery([namedParameter('customer_id', 42)]);

		expect(requestOAuth2).toHaveBeenNthCalledWith(
			1,
			'googleBigQueryOAuth2Api',
			expect.objectContaining({
				method: 'POST',
				body: {
					configuration: {
						query: {
							query: 'SELECT * FROM dataset.customers WHERE customer_id = @customer_id;',
							useLegacySql: false,
							parameterMode: 'NAMED',
							queryParameters: [
								{
									name: 'customer_id',
									parameterType: { type: 'STRING' },
									parameterValue: { value: '42' },
								},
							],
						},
					},
				},
			}),
		);
	});

	it('should expose a BigQuery type option on named query parameters', () => {
		// NODE-5865: Named query parameters must expose a BigQuery type option.
		const optionsProperty = description.find((property) => property.name === 'options');
		const queryParametersProperty = optionsProperty?.options
			?.filter(isNodeProperties)
			.find((option) => option.name === 'queryParameters');
		const namedParametersCollection = queryParametersProperty?.options
			?.filter(isNodePropertyCollection)
			.find((option) => option.name === 'namedParameters');
		const typeProperty = namedParametersCollection?.values.find((field) => field.name === 'type');

		expect(typeProperty).toBeDefined();
		expect(typeProperty?.type).toBe('options');
		expect(typeProperty?.default).toBe('STRING');

		const optionValues = typeProperty?.options
			?.filter(isNodePropertyOption)
			.map((option) => option.value);

		expect(optionValues).toEqual(
			expect.arrayContaining([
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
			]),
		);
	});

	it('should serialize null, undefined, falsy scalars, Date, and Buffer values cleanly', async () => {
		const sqlQuery =
			'MERGE dataset.customers AS target USING (SELECT @customer_id AS customer_id, @count AS count, @is_active AS is_active, @empty_text AS empty_text, @optional_id AS optional_id, @missing_id AS missing_id, @created_at AS created_at, @raw_bytes AS raw_bytes) AS source ON target.customer_id = source.customer_id WHEN NOT MATCHED THEN INSERT ROW;';
		const requestOAuth2 = await runExecuteQuery(
			[
				namedParameter('customer_id', 42, 'INT64'),
				namedParameter('count', 0, 'INT64'),
				namedParameter('is_active', false, 'BOOL'),
				namedParameter('empty_text', '', 'STRING'),
				namedParameter('optional_id', null, 'INT64'),
				namedParameter('missing_id', undefined, 'INT64'),
				namedParameter('created_at', new Date('2026-01-15T10:30:00Z'), 'TIMESTAMP'),
				namedParameter('raw_bytes', Buffer.from('hello'), 'BYTES'),
			],
			sqlQuery,
		);

		expect(requestOAuth2).toHaveBeenNthCalledWith(
			1,
			'googleBigQueryOAuth2Api',
			expect.objectContaining({
				method: 'POST',
				body: {
					configuration: {
						query: {
							query: sqlQuery,
							useLegacySql: false,
							parameterMode: 'NAMED',
							queryParameters: [
								{
									name: 'customer_id',
									parameterType: { type: 'INT64' },
									parameterValue: { value: '42' },
								},
								{
									name: 'count',
									parameterType: { type: 'INT64' },
									parameterValue: { value: '0' },
								},
								{
									name: 'is_active',
									parameterType: { type: 'BOOL' },
									parameterValue: { value: 'false' },
								},
								{
									name: 'empty_text',
									parameterType: { type: 'STRING' },
									parameterValue: { value: '' },
								},
								{
									name: 'optional_id',
									parameterType: { type: 'INT64' },
									parameterValue: { value: null },
								},
								{
									name: 'missing_id',
									parameterType: { type: 'INT64' },
									parameterValue: { value: null },
								},
								{
									name: 'created_at',
									parameterType: { type: 'TIMESTAMP' },
									parameterValue: { value: '2026-01-15T10:30:00.000Z' },
								},
								{
									name: 'raw_bytes',
									parameterType: { type: 'BYTES' },
									parameterValue: { value: 'aGVsbG8=' },
								},
							],
						},
					},
				},
			}),
		);
	});

	it('should default empty parameter type string to STRING', async () => {
		const requestOAuth2 = await runExecuteQuery([namedParameter('customer_id', 42, '')]);

		expect(requestOAuth2).toHaveBeenNthCalledWith(
			1,
			'googleBigQueryOAuth2Api',
			expect.objectContaining({
				method: 'POST',
				body: {
					configuration: {
						query: {
							query: 'SELECT * FROM dataset.customers WHERE customer_id = @customer_id;',
							useLegacySql: false,
							parameterMode: 'NAMED',
							queryParameters: [
								{
									name: 'customer_id',
									parameterType: { type: 'STRING' },
									parameterValue: { value: '42' },
								},
							],
						},
					},
				},
			}),
		);
	});

	it.each([
		{
			paramName: 'event_date',
			paramValue: new Date('2026-01-15T10:30:45.123Z'),
			paramType: 'DATE',
			expectedValue: '2026-01-15',
		},
		{
			paramName: 'event_datetime',
			paramValue: new Date('2026-01-15T10:30:45.123Z'),
			paramType: 'DATETIME',
			expectedValue: '2026-01-15T10:30:45.123',
		},
		{
			paramName: 'event_time',
			paramValue: new Date('2026-01-15T10:30:45.123Z'),
			paramType: 'TIME',
			expectedValue: '10:30:45.123',
		},
		{
			paramName: 'created_at',
			paramValue: new Date('2026-01-15T10:30:45.123Z'),
			paramType: 'TIMESTAMP',
			expectedValue: '2026-01-15T10:30:45.123Z',
		},
		{
			paramName: 'label',
			paramValue: new Date('2026-01-15T10:30:45.123Z'),
			paramType: 'STRING',
			expectedValue: '2026-01-15T10:30:45.123Z',
		},
		{
			paramName: 'invalid_date',
			paramValue: new Date('not-a-date'),
			paramType: 'DATE',
			expectedValue: 'Invalid Date',
		},
	])(
		'should format JS Date values for $paramType parameter ($paramName)',
		async ({ paramName, paramValue, paramType, expectedValue }) => {
			const sqlQuery = `SELECT * FROM dataset.events WHERE ${paramName} = @${paramName};`;
			const requestOAuth2 = await runExecuteQuery(
				[namedParameter(paramName, paramValue, paramType)],
				sqlQuery,
			);

			expect(requestOAuth2).toHaveBeenNthCalledWith(
				1,
				'googleBigQueryOAuth2Api',
				expect.objectContaining({
					method: 'POST',
					body: {
						configuration: {
							query: {
								query: sqlQuery,
								useLegacySql: false,
								parameterMode: 'NAMED',
								queryParameters: [
									{
										name: paramName,
										parameterType: { type: paramType },
										parameterValue: { value: expectedValue },
									},
								],
							},
						},
					},
				}),
			);
		},
	);

	it.each([
		{
			label: 'Luxon DateTime as TIMESTAMP',
			paramName: 'created_at',
			paramValue: DateTime.fromISO('2026-01-15T12:30:45.123+02:00', { setZone: true }),
			paramType: 'TIMESTAMP',
			expectedValue: '2026-01-15T12:30:45.123+02:00',
		},
		{
			label: 'Luxon DateTime in UTC as TIMESTAMP',
			paramName: 'created_at_utc',
			paramValue: DateTime.utc(2026, 1, 15, 10, 30, 45, 123),
			paramType: 'TIMESTAMP',
			expectedValue: '2026-01-15T10:30:45.123Z',
		},
		{
			label: 'Luxon DateTime in IANA timezone as TIMESTAMP',
			paramName: 'created_at_la',
			paramValue: DateTime.fromObject(
				{ year: 2026, month: 1, day: 15, hour: 12, minute: 30, second: 45, millisecond: 123 },
				{ zone: 'America/Los_Angeles' },
			),
			paramType: 'TIMESTAMP',
			expectedValue: '2026-01-15T12:30:45.123-08:00',
		},
		{
			label: 'BigQuery TIMESTAMP string with IANA timezone name verbatim',
			paramName: 'created_at_tz_name',
			paramValue: '2026-01-15 10:30:45.123456 America/Los_Angeles',
			paramType: 'TIMESTAMP',
			expectedValue: '2026-01-15 10:30:45.123456 America/Los_Angeles',
		},
		{
			label: 'Luxon DateTime as DATE',
			paramName: 'event_date',
			paramValue: DateTime.fromISO('2026-01-15T00:30:00.000+02:00', { setZone: true }),
			paramType: 'DATE',
			expectedValue: '2026-01-15',
		},
		{
			label: 'Luxon DateTime as DATETIME',
			paramName: 'event_datetime',
			paramValue: DateTime.fromISO('2026-01-15T12:30:45.123+02:00', { setZone: true }),
			paramType: 'DATETIME',
			expectedValue: '2026-01-15T12:30:45.123',
		},
		{
			label: 'Luxon DateTime as TIME',
			paramName: 'event_time',
			paramValue: DateTime.fromISO('2026-01-15T12:30:45.123+02:00', { setZone: true }),
			paramType: 'TIME',
			expectedValue: '12:30:45.123',
		},
		{
			label: 'Luxon DateTime as STRING without surrounding quotes',
			paramName: 'raw_now',
			paramValue: DateTime.utc(2026, 1, 15, 10, 30, 0),
			paramType: 'STRING',
			expectedValue: '2026-01-15T10:30:00.000Z',
		},
		{
			label: 'Luxon DateTime as JSON with valid JSON quotes',
			paramName: 'json_dt',
			paramValue: DateTime.fromISO('2026-01-15T12:30:45.123+02:00', { setZone: true }),
			paramType: 'JSON',
			expectedValue: '"2026-01-15T12:30:45.123+02:00"',
		},
		{
			label: 'invalid Luxon DateTime as JSON',
			paramName: 'json_bad_dt',
			paramValue: DateTime.invalid('bad input'),
			paramType: 'JSON',
			expectedValue: 'null',
		},
		{
			label: 'Luxon Duration as JSON with valid JSON quotes',
			paramName: 'json_dur',
			paramValue: Duration.fromObject({ hours: 2, minutes: 30 }),
			paramType: 'JSON',
			expectedValue: '"PT2H30M"',
		},
		{
			label: 'Luxon Interval as JSON with quoted ISO interval string',
			paramName: 'json_interval',
			paramValue: Interval.fromDateTimes(DateTime.utc(2026, 1, 1), DateTime.utc(2026, 1, 2)),
			paramType: 'JSON',
			expectedValue: '"2026-01-01T00:00:00.000Z/2026-01-02T00:00:00.000Z"',
		},
		{
			label: 'invalid Luxon Interval as JSON',
			paramName: 'json_bad_interval',
			paramValue: Interval.invalid('bad input'),
			paramType: 'JSON',
			expectedValue: 'null',
		},
		{
			label: 'Luxon Interval as STRING without surrounding quotes',
			paramName: 'str_interval',
			paramValue: Interval.fromDateTimes(DateTime.utc(2026, 1, 1), DateTime.utc(2026, 1, 2)),
			paramType: 'STRING',
			expectedValue: '2026-01-01T00:00:00.000Z/2026-01-02T00:00:00.000Z',
		},
		{
			label: 'invalid Luxon Interval as STRING',
			paramName: 'bad_interval',
			paramValue: Interval.invalid('bad input'),
			paramType: 'STRING',
			expectedValue: 'Invalid Interval',
		},
		{
			label: 'custom toISO-only object as JSON with quoted ISO string',
			paramName: 'json_custom_iso',
			paramValue: { toISO: () => '2026-01-15T10:30:00Z' },
			paramType: 'JSON',
			expectedValue: '"2026-01-15T10:30:00Z"',
		},
		{
			label: 'custom toISO-only object returning null as JSON',
			paramName: 'json_custom_iso_null',
			paramValue: { toISO: () => null },
			paramType: 'JSON',
			expectedValue: 'null',
		},
		{
			label: 'ISO timestamp string as DATE (preserving offset date)',
			paramName: 'iso_str_date',
			paramValue: '2026-01-15T00:30:00.000+02:00',
			paramType: 'DATE',
			expectedValue: '2026-01-15',
		},
		{
			label: 'ISO timestamp string as DATETIME (stripping offset)',
			paramName: 'iso_str_datetime',
			paramValue: '2026-01-15T12:30:45.123+02:00',
			paramType: 'DATETIME',
			expectedValue: '2026-01-15T12:30:45.123',
		},
		{
			label: 'zone-less DATETIME string with microseconds unchanged',
			paramName: 'micro_datetime',
			paramValue: '2026-01-15T10:30:45.123456',
			paramType: 'DATETIME',
			expectedValue: '2026-01-15T10:30:45.123456',
		},
		{
			label: 'ISO timestamp string as TIME (stripping date and offset)',
			paramName: 'iso_str_time',
			paramValue: '2026-01-15T12:30:45.123+02:00',
			paramType: 'TIME',
			expectedValue: '12:30:45.123',
		},
		{
			label: 'ISO time string with offset as TIME (stripping offset)',
			paramName: 'iso_time_offset',
			paramValue: '12:30:45.123+02:00',
			paramType: 'TIME',
			expectedValue: '12:30:45.123',
		},
		{
			label: 'bare TIME string with microseconds unchanged',
			paramName: 'micro_time',
			paramValue: '10:30:45.123456',
			paramType: 'TIME',
			expectedValue: '10:30:45.123456',
		},
		{
			label: 'ISO timestamp string as JSON with valid JSON quotes',
			paramName: 'iso_str_json',
			paramValue: '2026-01-15T12:30:45.123+02:00',
			paramType: 'JSON',
			expectedValue: '"2026-01-15T12:30:45.123+02:00"',
		},
		{
			label: 'already-quoted JSON ISO string as JSON without double encoding',
			paramName: 'quoted_iso_json',
			paramValue: '"2026-01-15T12:30:45.123+02:00"',
			paramType: 'JSON',
			expectedValue: '"2026-01-15T12:30:45.123+02:00"',
		},
		{
			label: 'malformed JSON string as JSON unchanged',
			paramName: 'bad_json_str',
			paramValue: '{"customerId":42',
			paramType: 'JSON',
			expectedValue: '{"customerId":42',
		},
		{
			label: 'invalid calendar ISO string as DATE unchanged',
			paramName: 'bad_iso_date',
			paramValue: '2026-02-30T10:30:00Z',
			paramType: 'DATE',
			expectedValue: '2026-02-30T10:30:00Z',
		},
		{
			label: 'invalid calendar ISO string as JSON unchanged',
			paramName: 'bad_iso_json',
			paramValue: '2026-02-30T10:30:00Z',
			paramType: 'JSON',
			expectedValue: '2026-02-30T10:30:00Z',
		},
		{
			label: 'JS Date as JSON with valid JSON quotes',
			paramName: 'json_date',
			paramValue: new Date('2026-01-15T10:30:45.123Z'),
			paramType: 'JSON',
			expectedValue: '"2026-01-15T10:30:45.123Z"',
		},
		{
			label: 'Buffer as JSON',
			paramName: 'json_buf',
			paramValue: Buffer.from('hello'),
			paramType: 'JSON',
			expectedValue: '{"type":"Buffer","data":[104,101,108,108,111]}',
		},
		{
			label: 'pre-serialized JSON string as JSON without double encoding',
			paramName: 'json_str',
			paramValue: '{"customerId":42}',
			paramType: 'JSON',
			expectedValue: '{"customerId":42}',
		},
		{
			label: 'invalid Luxon DateTime',
			paramName: 'bad_dt',
			paramValue: DateTime.invalid('bad input'),
			paramType: 'TIMESTAMP',
			expectedValue: 'Invalid DateTime',
		},
		{
			label: 'Luxon Duration via toISO without surrounding quotes',
			paramName: 'dur',
			paramValue: Duration.fromObject({ hours: 2, minutes: 30 }),
			paramType: 'TIME',
			expectedValue: 'PT2H30M',
		},
		{
			label: 'object with toJSON returning undefined',
			paramName: 'empty_obj',
			paramValue: { toJSON: () => undefined },
			paramType: 'JSON',
			expectedValue: null,
		},
	])(
		'should serialize $label cleanly',
		async ({ paramName, paramValue, paramType, expectedValue }) => {
			const sqlQuery = `SELECT * FROM dataset.events WHERE ${paramName} = @${paramName};`;
			const requestOAuth2 = await runExecuteQuery(
				[namedParameter(paramName, paramValue, paramType)],
				sqlQuery,
			);

			expect(requestOAuth2).toHaveBeenNthCalledWith(
				1,
				'googleBigQueryOAuth2Api',
				expect.objectContaining({
					method: 'POST',
					body: {
						configuration: {
							query: {
								query: sqlQuery,
								useLegacySql: false,
								parameterMode: 'NAMED',
								queryParameters: [
									{
										name: paramName,
										parameterType: { type: paramType },
										parameterValue: { value: expectedValue },
									},
								],
							},
						},
					},
				}),
			);
		},
	);

	it.each([
		{ label: 'null queryParameters', queryParameters: null },
		{ label: 'missing namedParameters', queryParameters: {} },
		{ label: 'empty namedParameters array', queryParameters: { namedParameters: [] } },
		{
			label: 'namedParameters with only blank name row',
			queryParameters: { namedParameters: [namedParameter('', '', 'STRING')] },
		},
		{
			label: 'namedParameters with only whitespace name row',
			queryParameters: { namedParameters: [namedParameter('   ', 'ignored', 'INT64')] },
		},
	])('should omit queryParameters and parameterMode for $label', async ({ queryParameters }) => {
		const sqlQuery = 'SELECT 1;';
		const requestOAuth2 = await runExecuteQueryWithOptions(queryParameters, sqlQuery);

		expect(requestOAuth2).toHaveBeenNthCalledWith(
			1,
			'googleBigQueryOAuth2Api',
			expect.objectContaining({
				method: 'POST',
				body: {
					configuration: {
						query: {
							query: sqlQuery,
							useLegacySql: false,
						},
					},
				},
			}),
		);
	});

	it('should filter out blank named parameter rows and trim valid names', async () => {
		const sqlQuery = 'SELECT * FROM dataset.customers WHERE customer_id = @customer_id;';
		const requestOAuth2 = await runExecuteQuery(
			[
				namedParameter('', 'ignored', 'STRING'),
				namedParameter('  customer_id  ', 42, ' int64 '),
				namedParameter('   ', 'also ignored', 'INT64'),
			],
			sqlQuery,
		);

		expect(requestOAuth2).toHaveBeenNthCalledWith(
			1,
			'googleBigQueryOAuth2Api',
			expect.objectContaining({
				method: 'POST',
				body: {
					configuration: {
						query: {
							query: sqlQuery,
							useLegacySql: false,
							parameterMode: 'NAMED',
							queryParameters: [
								{
									name: 'customer_id',
									parameterType: { type: 'INT64' },
									parameterValue: { value: '42' },
								},
							],
						},
					},
				},
			}),
		);
	});

	it.each([
		{
			label: 'array value with default STRING type',
			param: namedParameter('ids', ['a', 'b']),
			expectedType: 'STRING',
		},
		{
			label: 'plain object value with STRING type',
			param: namedParameter('customer', { id: 42 }, 'STRING'),
			expectedType: 'STRING',
		},
		{
			label: 'array value with INT64 type',
			param: namedParameter('location', [1, 2], 'INT64'),
			expectedType: 'INT64',
		},
	])(
		'should throw NodeOperationError for $label instead of silently JSON-stringifying',
		async ({ param, expectedType }) => {
			await expect(
				runExecuteQuery(
					[param],
					`SELECT * FROM dataset.customers WHERE id = @${String(param.name)};`,
				),
			).rejects.toMatchObject({
				name: NodeOperationError.name,
				message: `Array and struct values are not supported for parameter "${String(param.name)}" of type "${expectedType}"`,
				description:
					'Select type "JSON" to pass an object or array as a JSON parameter, or convert the value to a string.',
			});
		},
	);

	it('should send typed named parameters through GoogleBigQuery v2.2 node execution', async () => {
		const nodeType = new GoogleBigQuery().getNodeType(2.2);
		const sqlQuery = 'SELECT * FROM dataset.customers WHERE customer_id = @customer_id;';
		const nodeParameters: IDataObject = {
			resource: 'database',
			operation: 'executeQuery',
			authentication: 'oAuth2',
			projectId: 'test-project',
			sqlQuery,
			options: {
				queryParameters: {
					namedParameters: [namedParameter('customer_id', 42, 'INT64')],
				},
			},
		};
		const requestOAuth2 = vi.fn().mockResolvedValue({
			jobReference: { jobId: 'job_123' },
			status: { state: 'DONE' },
		});
		const executeFunctions = mock<IExecuteFunctions>({
			getExecutionCancelSignal: () => undefined,
			getInputData: () => [{ json: {} }],
			getNode: () => mock<INode>({ typeVersion: 2.2 }),
			getNodeParameter: ((name: string, _itemIndex: number, fallbackValue?: unknown) =>
				nodeParameters[name] ?? fallbackValue) as IExecuteFunctions['getNodeParameter'],
			evaluateExpression: (expression: string) => expression,
			helpers: mock({ constructExecutionMetaData, requestOAuth2 }),
		});

		await nodeType.execute?.call(executeFunctions);

		expect(requestOAuth2).toHaveBeenNthCalledWith(
			1,
			'googleBigQueryOAuth2Api',
			expect.objectContaining({
				method: 'POST',
				body: {
					configuration: {
						query: {
							query: sqlQuery,
							useLegacySql: false,
							parameterMode: 'NAMED',
							queryParameters: [
								{
									name: 'customer_id',
									parameterType: { type: 'INT64' },
									parameterValue: { value: '42' },
								},
							],
						},
					},
				},
			}),
		);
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

	const namedParameter = (name: string, value: string, type: string): INodeParameters => ({
		name,
		value,
		type,
	});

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
							projectId: {
								__rl: true,
								value: 'test-project-luxon',
								mode: 'id',
							},
							sqlQuery: 'SELECT 1;',
							options: {
								queryParameters: {
									namedParameters: [
										namedParameter('today_date', '={{ $today }}', 'DATE'),
										namedParameter('today_datetime', '={{ $today }}', 'DATETIME'),
										namedParameter('today_time', '={{ $today }}', 'TIME'),
										namedParameter('today_timestamp', '={{ $today }}', 'TIMESTAMP'),
										namedParameter('today_json', '={{ $today }}', 'JSON'),
										namedParameter('today_string', '={{ $today }}', 'STRING'),
										namedParameter(
											'fixed_date',
											'={{ DateTime.fromISO("2026-01-15T12:30:45.123+02:00", { setZone: true }) }}',
											'DATE',
										),
										namedParameter(
											'fixed_datetime',
											'={{ DateTime.fromISO("2026-01-15T12:30:45.123+02:00", { setZone: true }) }}',
											'DATETIME',
										),
										namedParameter(
											'fixed_time',
											'={{ DateTime.fromISO("2026-01-15T12:30:45.123+02:00", { setZone: true }) }}',
											'TIME',
										),
										namedParameter(
											'fixed_timestamp',
											'={{ DateTime.fromISO("2026-01-15T12:30:45.123+02:00", { setZone: true }) }}',
											'TIMESTAMP',
										),
										namedParameter(
											'fixed_json',
											'={{ DateTime.fromISO("2026-01-15T12:30:45.123+02:00", { setZone: true }) }}',
											'JSON',
										),
										namedParameter(
											'interval_json',
											'={{ Interval.fromDateTimes(DateTime.utc(2026, 1, 1), DateTime.utc(2026, 1, 2)) }}',
											'JSON',
										),
										namedParameter(
											'interval_string',
											'={{ Interval.fromDateTimes(DateTime.utc(2026, 1, 1), DateTime.utc(2026, 1, 2)) }}',
											'STRING',
										),
										namedParameter(
											'duration_json',
											'={{ Duration.fromObject({ hours: 2, minutes: 30 }) }}',
											'JSON',
										),
									],
								},
							},
						},
						id: 'bigquery-luxon',
						name: 'Google BigQuery',
						type: 'n8n-nodes-base.googleBigQuery',
						typeVersion: 2.2,
						position: [620, 340],
						credentials: {
							googleApi: {
								id: '66',
								name: 'Google account 5',
							},
						},
					},
				],
				connections: {
					'When clicking "Execute Workflow"': {
						main: [
							[
								{
									node: 'Google BigQuery',
									type: 'main',
									index: 0,
								},
							],
						],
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
			expect(capturedQueryParameters).toBeDefined();
			const byName = new Map(capturedQueryParameters!.map((param) => [param.name, param]));

			expect(byName.get('today_date')).toEqual({
				name: 'today_date',
				parameterType: { type: 'DATE' },
				parameterValue: { value: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
			});
			expect(byName.get('today_datetime')).toEqual({
				name: 'today_datetime',
				parameterType: { type: 'DATETIME' },
				parameterValue: { value: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T00:00:00\.000$/) },
			});
			expect(byName.get('today_time')).toEqual({
				name: 'today_time',
				parameterType: { type: 'TIME' },
				parameterValue: { value: '00:00:00.000' },
			});
			expect(byName.get('today_timestamp')).toEqual({
				name: 'today_timestamp',
				parameterType: { type: 'TIMESTAMP' },
				parameterValue: {
					value: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T00:00:00\.000(?:Z|[+-]\d{2}:\d{2})$/),
				},
			});
			const todayJson = byName.get('today_json');
			expect(todayJson?.parameterType).toEqual({ type: 'JSON' });
			expect(typeof todayJson?.parameterValue.value).toBe('string');
			expect(JSON.parse(todayJson!.parameterValue.value!)).toMatch(
				/^\d{4}-\d{2}-\d{2}T00:00:00\.000(?:Z|[+-]\d{2}:\d{2})$/,
			);
			expect(byName.get('today_string')).toEqual({
				name: 'today_string',
				parameterType: { type: 'STRING' },
				parameterValue: {
					value: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T00:00:00\.000(?:Z|[+-]\d{2}:\d{2})$/),
				},
			});

			expect(byName.get('fixed_date')).toEqual({
				name: 'fixed_date',
				parameterType: { type: 'DATE' },
				parameterValue: { value: '2026-01-15' },
			});
			expect(byName.get('fixed_datetime')).toEqual({
				name: 'fixed_datetime',
				parameterType: { type: 'DATETIME' },
				parameterValue: { value: '2026-01-15T12:30:45.123' },
			});
			expect(byName.get('fixed_time')).toEqual({
				name: 'fixed_time',
				parameterType: { type: 'TIME' },
				parameterValue: { value: '12:30:45.123' },
			});
			expect(byName.get('fixed_timestamp')).toEqual({
				name: 'fixed_timestamp',
				parameterType: { type: 'TIMESTAMP' },
				parameterValue: { value: '2026-01-15T12:30:45.123+02:00' },
			});
			expect(byName.get('fixed_json')).toEqual({
				name: 'fixed_json',
				parameterType: { type: 'JSON' },
				parameterValue: { value: '"2026-01-15T12:30:45.123+02:00"' },
			});
			expect(byName.get('interval_json')).toEqual({
				name: 'interval_json',
				parameterType: { type: 'JSON' },
				parameterValue: { value: '"2026-01-01T00:00:00.000Z/2026-01-02T00:00:00.000Z"' },
			});
			expect(byName.get('interval_string')).toEqual({
				name: 'interval_string',
				parameterType: { type: 'STRING' },
				parameterValue: { value: '2026-01-01T00:00:00.000Z/2026-01-02T00:00:00.000Z' },
			});
			expect(byName.get('duration_json')).toEqual({
				name: 'duration_json',
				parameterType: { type: 'JSON' },
				parameterValue: { value: '"PT2H30M"' },
			});
		},
	});
});
