import { DateTime, Interval } from 'luxon';
import type {
	IDataObject,
	IExecuteFunctions,
	INode,
	INodeExecutionData,
	INodeProperties,
} from 'n8n-workflow';
import { NodeOperationError, requestPath } from 'n8n-workflow';

import { sleep } from '@n8n/utils/sleep';
import { resolveExpressions, updateDisplayOptions } from '@utils/utilities';

import type { ResponseWithJobReference } from '../../helpers/interfaces';
import { prepareOutput } from '../../helpers/utils';
import { googleBigQueryApiRequestAllItems, googleBigQueryApiRequest } from '../../transport';

interface INamedQueryParameter {
	name: string;
	value: unknown;
	type?: string;
}

interface IQueryParameterOptions {
	namedParameters?: INamedQueryParameter[];
}

interface IToIsoLike {
	toISO: () => string | null;
}

const ISO_DATE_TIME_REGEX =
	/^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}(?::?\d{2})?)?$/;

const ISO_DATE_TIME_WITH_OFFSET_REGEX =
	/^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}(?::?\d{2})?)$/;

const ISO_TIME_WITH_OFFSET_REGEX =
	/^\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}(?::?\d{2})?)$/;

function isToIsoLike(value: object): value is IToIsoLike {
	return 'toISO' in value && typeof value.toISO === 'function';
}

function extractIntervalIso(value: Interval): string | null {
	if (!value.isValid) {
		return null;
	}
	// Core cleanupParameterData converts nested Luxon DateTime fields (s/e) to ISO strings,
	// which breaks value.toISO() at runtime when read via getNodeParameter('options').
	const start: unknown = value.start;
	const end: unknown = value.end;
	if (typeof start === 'string' && typeof end === 'string') {
		return `${start}/${end}`;
	}
	return value.toISO();
}

function parseIsoString(value: string): DateTime | undefined {
	// Keep the value's own timezone offset; fall back to UTC when no offset is present.
	const parsed = DateTime.fromISO(value, { setZone: true, zone: 'utc' });
	return parsed.isValid ? parsed : undefined;
}

function formatDateTimeForParameterType(
	dateTime: DateTime,
	parameterType: string,
	fallback: string,
): string {
	if (!dateTime.isValid) {
		return fallback;
	}

	switch (parameterType) {
		case 'DATE':
			return dateTime.toISODate();
		case 'DATETIME':
			return dateTime.toISO({ includeOffset: false });
		case 'TIME':
			return dateTime.toISOTime({ includeOffset: false });
		case 'TIMESTAMP':
		default:
			// Matches BigQuery TIMESTAMP canonical format:
			// YYYY-[M]M-[D]D[( |T)[H]H:[M]M:[S]S[.F]][time zone] (with T and Z or ±HH:MM).
			return dateTime.toISO();
	}
}

function serializeStringParameterValue(value: string, parameterType: string): string {
	// Core cleanupParameterData converts nested Luxon DateTime values (such as {{ $now }} and
	// {{ $today }}) to ISO strings before execute() runs. Normalize ISO strings when they carry
	// components the target BigQuery type rejects, and leave other strings untouched.
	if (
		(parameterType === 'DATE' && ISO_DATE_TIME_REGEX.test(value)) ||
		(parameterType === 'DATETIME' && ISO_DATE_TIME_WITH_OFFSET_REGEX.test(value)) ||
		(parameterType === 'TIME' &&
			(ISO_DATE_TIME_REGEX.test(value) || ISO_TIME_WITH_OFFSET_REGEX.test(value)))
	) {
		const parsed = parseIsoString(value);
		if (parsed) {
			return formatDateTimeForParameterType(parsed, parameterType, value);
		}
	}

	if (parameterType === 'JSON' && ISO_DATE_TIME_WITH_OFFSET_REGEX.test(value)) {
		if (parseIsoString(value)) {
			return JSON.stringify(value);
		}
	}

	return value;
}

function serializeQueryParameterValue(
	value: unknown,
	parameterType: string,
	context: { node: INode; itemIndex: number; parameterName: string },
): string | null {
	if (value === null || value === undefined) {
		return null;
	}
	if (typeof value === 'string') {
		return serializeStringParameterValue(value, parameterType);
	}
	if (typeof value === 'object') {
		if (parameterType === 'JSON') {
			if (isToIsoLike(value) && !('toJSON' in value && typeof value.toJSON === 'function')) {
				const isoValue = Interval.isInterval(value) ? extractIntervalIso(value) : value.toISO();
				return JSON.stringify(typeof isoValue === 'string' ? isoValue : null);
			}
			const serialized = JSON.stringify(value);
			return serialized ?? null;
		}
		if (value instanceof Date) {
			// JS Date carries no timezone; format in UTC so output does not depend on host TZ.
			return formatDateTimeForParameterType(
				DateTime.fromJSDate(value, { zone: 'utc' }),
				parameterType,
				String(value),
			);
		}
		if (Buffer.isBuffer(value)) {
			return value.toString('base64');
		}
		if (isToIsoLike(value)) {
			const isoValue = Interval.isInterval(value) ? extractIntervalIso(value) : value.toISO();
			if (typeof isoValue !== 'string') {
				return String(value);
			}
			if (parameterType === 'DATE' || parameterType === 'DATETIME' || parameterType === 'TIME') {
				const parsed = parseIsoString(isoValue);
				if (parsed) {
					return formatDateTimeForParameterType(parsed, parameterType, isoValue);
				}
			}
			return isoValue;
		}
		throw new NodeOperationError(
			context.node,
			`Array and struct values are not supported for parameter "${context.parameterName}" of type "${parameterType}"`,
			{
				description:
					'Select type "JSON" to pass an object or array as a JSON parameter, or convert the value to a string.',
				itemIndex: context.itemIndex,
			},
		);
	}
	return String(value);
}

const properties: INodeProperties[] = [
	{
		displayName: 'SQL Query',
		name: 'sqlQuery',
		type: 'string',
		noDataExpression: true,
		typeOptions: {
			editor: 'sqlEditor',
		},
		displayOptions: {
			hide: {
				'/options.useLegacySql': [true],
			},
		},
		default: '',
		placeholder: 'SELECT * FROM dataset.table LIMIT 100',
		description:
			'SQL query to execute, you can find more information <a href="https://cloud.google.com/bigquery/docs/reference/standard-sql/query-syntax" target="_blank">here</a>. Standard SQL syntax used by default, but you can also use Legacy SQL syntax by using optinon \'Use Legacy SQL\'.',
	},
	{
		displayName: 'SQL Query',
		name: 'sqlQuery',
		type: 'string',
		noDataExpression: true,
		typeOptions: {
			editor: 'sqlEditor',
		},
		displayOptions: {
			show: {
				'/options.useLegacySql': [true],
			},
		},
		default: '',
		placeholder: 'SELECT * FROM [project:dataset.table] LIMIT 100;',
		hint: 'Legacy SQL syntax',
		description:
			'SQL query to execute, you can find more information about Legacy SQL syntax <a href="https://cloud.google.com/bigquery/docs/reference/standard-sql/query-syntax" target="_blank">here</a>',
	},
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add option',
		default: {},
		options: [
			{
				displayName: 'Default Dataset Name or ID',
				name: 'defaultDataset',
				type: 'options',
				typeOptions: {
					loadOptionsMethod: 'getDatasets',
					loadOptionsDependsOn: ['projectId.value'],
				},
				default: '',
				description:
					'If not set, all table names in the query string must be qualified in the format \'datasetId.tableId\'. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
			{
				displayName: 'Dry Run',
				name: 'dryRun',
				type: 'boolean',
				default: false,
				description:
					"Whether set to true BigQuery doesn't run the job. Instead, if the query is valid, BigQuery returns statistics about the job such as how many bytes would be processed. If the query is invalid, an error returns.",
			},
			{
				displayName: 'Include Schema in Output',
				name: 'includeSchema',
				type: 'boolean',
				default: false,
				description:
					"Whether to include the schema in the output. If set to true, the output will contain key '_schema' with the schema of the table.",
				displayOptions: {
					hide: {
						rawOutput: [true],
					},
				},
			},
			{
				displayName: 'Location (Region)',
				name: 'location',
				type: 'string',
				default: '',
				placeholder: 'e.g. europe-west3',
				description:
					'Location or the region where data would be stored and processed. Pricing for storage and analysis is also defined by location of data and reservations, more information <a href="https://cloud.google.com/bigquery/docs/locations" target="_blank">here</a>.',
			},
			{
				displayName: 'Maximum Bytes Billed',
				name: 'maximumBytesBilled',
				type: 'string',
				default: '',
				description:
					'Limits the bytes billed for this query. Queries with bytes billed above this limit will fail (without incurring a charge). String in <a href="https://developers.google.com/discovery/v1/type-format?utm_source=cloud.google.com&utm_medium=referral" target="_blank">Int64Value</a> format',
			},
			{
				displayName: 'Max Results Per Page',
				name: 'maxResults',
				type: 'number',
				default: 1000,
				description:
					'Maximum number of results to return per page of results. This is particularly useful when dealing with large datasets. It will not affect the total number of results returned, e.g. rows in a table. You can use LIMIT in your SQL query to limit the number of rows returned.',
			},
			{
				displayName: 'Timeout',
				name: 'timeoutMs',
				type: 'number',
				default: 10000,
				hint: 'How long to wait for the query to complete, in milliseconds',
				description:
					'Specifies the maximum amount of time, in milliseconds, that the client is willing to wait for the query to complete. Be aware that the call is not guaranteed to wait for the specified timeout; it typically returns after around 200 seconds (200,000 milliseconds), even if the query is not complete.',
			},
			{
				displayName: 'Raw Output',
				name: 'rawOutput',
				type: 'boolean',
				default: false,
				displayOptions: {
					hide: {
						dryRun: [true],
					},
				},
			},
			{
				displayName: 'Use Legacy SQL',
				name: 'useLegacySql',
				type: 'boolean',
				default: false,
				description:
					"Whether to use BigQuery's legacy SQL dialect for this query. If set to false, the query will use BigQuery's standard SQL.",
			},
			{
				displayName: 'Return Integers as Numbers',
				name: 'returnAsNumbers',
				type: 'boolean',
				default: false,
				description:
					'Whether all integer values will be returned as numbers. If set to false, all integer values will be returned as strings.',
			},
			{
				displayName: 'Query Parameters (Named)',
				name: 'queryParameters',
				type: 'fixedCollection',
				description:
					'Use <a href="https://cloud.google.com/bigquery/docs/parameterized-queries#using_structs_in_parameterized_queries" target="_blank">parameterized queries</a> to prevent SQL injections. Positional arguments are not supported at the moment. This feature won\'t be available when using legacy SQL.',
				displayOptions: {
					hide: {
						'/options.useLegacySql': [true],
					},
				},
				typeOptions: {
					multipleValues: true,
				},
				placeholder: 'Add Parameter',
				default: {
					namedParameters: [
						{
							name: '',
							value: '',
							type: 'STRING',
						},
					],
				},
				options: [
					{
						name: 'namedParameters',
						displayName: 'Named Parameter',
						values: [
							{
								displayName: 'Name',
								name: 'name',
								type: 'string',
								default: '',
								description: 'Name of the parameter',
							},
							{
								displayName: 'Value',
								name: 'value',
								type: 'string',
								default: '',
								description:
									'The substitute value for the parameter. Arrays and struct types mentioned in <a href="https://cloud.google.com/bigquery/docs/parameterized-queries#using_structs_in_parameterized_queries" target="_blank">the official documentation</a> are not yet supported.',
							},
							{
								displayName: 'Type',
								name: 'type',
								type: 'options',
								default: 'STRING',
								description: 'BigQuery data type of the parameter',
								options: [
									{ name: 'BigNumeric', value: 'BIGNUMERIC' },
									{ name: 'Boolean', value: 'BOOL' },
									{ name: 'Bytes', value: 'BYTES' },
									{ name: 'Date', value: 'DATE' },
									{ name: 'DateTime', value: 'DATETIME' },
									{ name: 'Float64', value: 'FLOAT64' },
									{ name: 'Geography', value: 'GEOGRAPHY' },
									{ name: 'Int64', value: 'INT64' },
									{ name: 'Interval', value: 'INTERVAL' },
									{ name: 'JSON', value: 'JSON' },
									{ name: 'Numeric', value: 'NUMERIC' },
									{ name: 'String', value: 'STRING' },
									{ name: 'Time', value: 'TIME' },
									{ name: 'Timestamp', value: 'TIMESTAMP' },
								],
							},
						],
					},
				],
			},
		],
	},
];

const displayOptions = {
	show: {
		resource: ['database'],
		operation: ['executeQuery'],
	},
};

export const description = updateDisplayOptions(displayOptions, properties);

export async function execute(this: IExecuteFunctions): Promise<INodeExecutionData[]> {
	const abortSignal = this.getExecutionCancelSignal();
	const items = this.getInputData();
	const length = items.length;

	const returnData: INodeExecutionData[] = [];

	let jobs = [];
	let maxResults = 1000;
	let timeoutMs = 10000;

	for (let i = 0; i < length; i++) {
		try {
			const rawSqlQuery = this.getNodeParameter('sqlQuery', i) as string;

			const options = this.getNodeParameter('options', i) as {
				defaultDataset?: string;
				dryRun?: boolean;
				includeSchema?: boolean;
				location?: string;
				maximumBytesBilled?: string;
				maxResults?: number;
				timeoutMs?: number;
				rawOutput?: boolean;
				useLegacySql?: boolean;
				returnAsNumbers?: boolean;
				queryParameters?: IQueryParameterOptions;
			};

			const projectId = this.getNodeParameter('projectId', i, undefined, {
				extractValue: true,
			});

			const sqlQuery = resolveExpressions(
				rawSqlQuery,
				(resolvable) => this.evaluateExpression(resolvable, i),
				{ legacy: this.getNode().typeVersion < 2.2 },
			);

			let rawOutput = false;
			let includeSchema = false;

			if (options.rawOutput !== undefined) {
				rawOutput = options.rawOutput;
				delete options.rawOutput;
			}

			if (options.includeSchema !== undefined) {
				includeSchema = options.includeSchema;
				delete options.includeSchema;
			}

			if (options.maxResults) {
				maxResults = options.maxResults;
				delete options.maxResults;
			}

			if (options.timeoutMs) {
				timeoutMs = options.timeoutMs;
				delete options.timeoutMs;
			}

			const body: IDataObject = { ...options };

			body.query = sqlQuery;

			if (body.defaultDataset) {
				body.defaultDataset = {
					datasetId: options.defaultDataset,
					projectId,
				};
			}

			if (body.useLegacySql === undefined) {
				body.useLegacySql = false;
			}

			if (body.queryParameters !== undefined) {
				const rawNamedParameters = options.queryParameters?.namedParameters;
				const namedParameters = Array.isArray(rawNamedParameters)
					? rawNamedParameters.filter(
							(parameter) => typeof parameter?.name === 'string' && parameter.name.trim() !== '',
						)
					: [];

				if (namedParameters.length > 0) {
					body.parameterMode = 'NAMED';

					body.queryParameters = namedParameters.map(({ name, value, type }) => {
						const parameterName = name.trim();
						const parameterType =
							typeof type === 'string' && type.trim() !== '' ? type.trim().toUpperCase() : 'STRING';

						return {
							name: parameterName,
							parameterType: { type: parameterType },
							parameterValue: {
								value: serializeQueryParameterValue(value, parameterType, {
									node: this.getNode(),
									itemIndex: i,
									parameterName,
								}),
							},
						};
					});
				} else {
					delete body.queryParameters;
				}
			}

			//https://cloud.google.com/bigquery/docs/reference/rest/v2/jobs/insert
			const response: ResponseWithJobReference = await googleBigQueryApiRequest.call(
				this,
				'POST',
				requestPath`/v2/projects/${projectId}/jobs`,
				{
					configuration: {
						query: body,
					},
				},
			);

			if (!response?.jobReference?.jobId) {
				throw new NodeOperationError(this.getNode(), `No job ID returned, item ${i}`, {
					description: `sql: ${sqlQuery}`,
					itemIndex: i,
				});
			}

			const jobId = response?.jobReference?.jobId;
			const raw = rawOutput || options.dryRun || false;
			const location = options.location || response.jobReference.location;

			if (response.status?.state === 'DONE') {
				const qs = { location, maxResults, timeoutMs };

				//https://cloud.google.com/bigquery/docs/reference/rest/v2/jobs/getQueryResults
				const queryResponse: IDataObject = await googleBigQueryApiRequestAllItems.call(
					this,
					'GET',
					requestPath`/v2/projects/${projectId}/queries/${jobId}`,
					undefined,
					qs,
				);

				if (body.returnAsNumbers === true) {
					const numericDataTypes = ['INTEGER', 'NUMERIC', 'FLOAT', 'BIGNUMERIC']; // https://cloud.google.com/bigquery/docs/schemas#standard_sql_data_types
					const schema: IDataObject = queryResponse?.schema as IDataObject;
					const schemaFields: IDataObject[] = schema.fields as IDataObject[];
					const schemaDataTypes: string[] = schemaFields?.map(
						(field: IDataObject) => field.type as string,
					);
					const rows: IDataObject[] = queryResponse.rows as IDataObject[];

					for (const row of rows) {
						if (!row?.f || !Array.isArray(row.f)) continue;
						row.f.forEach((entry: IDataObject, index: number) => {
							if (entry && typeof entry === 'object' && 'v' in entry) {
								// Skip this row if it's null or doesn't have 'f' as an array
								const value = entry.v;
								if (numericDataTypes.includes(schemaDataTypes[index])) {
									entry.v = Number(value);
								}
							}
						});
					}
				}

				returnData.push(...prepareOutput.call(this, queryResponse, i, raw, includeSchema));
			} else {
				jobs.push({ jobId, projectId, i, raw, includeSchema, location });
			}
		} catch (error) {
			if (this.continueOnFail()) {
				const executionErrorData = this.helpers.constructExecutionMetaData(
					this.helpers.returnJsonArray({ error: error.message }),
					{ itemData: { item: i } },
				);
				returnData.push(...executionErrorData);
				continue;
			}
			if (error instanceof NodeOperationError) {
				throw error;
			}
			if ((error.message as string).includes('location') || error.httpCode === '404') {
				error.description =
					"Are you sure your table is in that region? You can specify the region using the 'Location' parameter from options.";
			}

			if (error.httpCode === '403' && error.message.includes('Drive')) {
				error.description =
					'If your table(s) pull from a document in Google Drive, make sure that document is shared with your user';
			}

			throw new NodeOperationError(this.getNode(), error as Error, {
				itemIndex: i,
				description: error.description,
			});
		}
	}

	let waitTime = 1000;
	outerLoop: while (jobs.length > 0) {
		const settledJobs: string[] = [];

		for (const job of jobs) {
			if (abortSignal?.aborted) {
				break outerLoop;
			}
			try {
				const qs: IDataObject = job.location ? { location: job.location } : {};

				qs.maxResults = maxResults;
				qs.timeoutMs = timeoutMs;

				//https://cloud.google.com/bigquery/docs/reference/rest/v2/jobs/getQueryResults
				const response: IDataObject = await googleBigQueryApiRequestAllItems.call(
					this,
					'GET',
					requestPath`/v2/projects/${job.projectId}/queries/${job.jobId}`,
					undefined,
					qs,
				);

				if (response.jobComplete) {
					settledJobs.push(job.jobId);

					returnData.push(...prepareOutput.call(this, response, job.i, job.raw, job.includeSchema));
				}
				if ((response?.errors as IDataObject[])?.length) {
					const errorMessages = (response.errors as IDataObject[]).map((error) => error.message);
					throw new NodeOperationError(
						this.getNode(),
						`Error(s) ocurring while executing query from item ${job.i.toString()}: ${errorMessages.join(
							', ',
						)}`,
						{ level: 'warning' },
					);
				}
			} catch (error) {
				if (this.continueOnFail()) {
					settledJobs.push(job.jobId);
					const executionErrorData = this.helpers.constructExecutionMetaData(
						this.helpers.returnJsonArray({ error: error.message }),
						{ itemData: { item: job.i } },
					);
					returnData.push(...executionErrorData);
					continue;
				}
				throw new NodeOperationError(this.getNode(), error as Error, {
					itemIndex: job.i,
					description: error.description,
				});
			}
		}

		jobs = jobs.filter((job) => !settledJobs.includes(job.jobId));

		if (jobs.length > 0) {
			await sleep(waitTime);
			if (waitTime < 30000) {
				waitTime = waitTime * 2;
			}
		}
	}

	return returnData;
}
