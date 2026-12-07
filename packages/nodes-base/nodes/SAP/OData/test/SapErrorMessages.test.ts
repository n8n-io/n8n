import type { Mock } from 'vitest';
import type { IExecuteFunctions, INode } from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';
import { normalizeHttpError } from '../helpers/HttpStatus';
import { ODataErrorHandler } from '../helpers/ErrorHandler';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';
import { SapOData } from '../SapOData.node';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

// SAP error containers with several messages and the title and hints
// of errors with a SAP code
const node: INode = {
	id: 'err',
	name: 'SAP OData',
	type: 'sapOData',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

const MAIN = 'Unable to process this entity without a corresponding customer';
const CAUSE = 'Customer could not be determined for CustomerID ZZNOX.';
const WARNING = 'Country DE was used as default.';

// SAP Gateway V2 repeats the main message as first errordetails entry
const v2Body = {
	error: {
		code: 'ZMOCK_MSG/034',
		message: { lang: 'en', value: MAIN },
		innererror: {
			errordetails: [
				{ code: 'ZMOCK_MSG/034', message: MAIN, propertyref: '', severity: 'error', target: '' },
				{
					code: 'ZMOCK_MSG/033',
					message: CAUSE,
					propertyref: '',
					severity: 'error',
					target: 'CustomerID',
				},
				{
					code: 'ZMOCK_MSG/010',
					message: WARNING,
					propertyref: '',
					severity: 'warning',
					target: '',
				},
			],
		},
	},
};

const v4Body = {
	error: {
		code: 'ZMOCK_MSG/034',
		message: MAIN,
		details: [
			{ code: 'ZMOCK_MSG/033', message: CAUSE, target: 'CustomerID', '@Common.numericSeverity': 4 },
			{ code: 'ZMOCK_MSG/010', message: WARNING, '@SAP__common.numericSeverity': 3 },
			{ code: 'ZMOCK_MSG/034', message: MAIN },
		],
	},
};

const httpError = (status: number, body: unknown) =>
	Object.assign(new Error(`Request failed with status code ${status}`), {
		httpCode: String(status),
		context: { data: body },
	});

function thrown(fn: () => unknown): Record<string, unknown> {
	try {
		fn();
	} catch (error) {
		return error as Record<string, unknown>;
	}
	throw new Error('expected an error');
}

describe('SAP message list', () => {
	it('lists V2 messages main first, without the repeated main message, with severity and target', () => {
		expect(normalizeHttpError(httpError(400, v2Body)).sapMessages).toEqual([
			{ code: 'ZMOCK_MSG/034', message: MAIN, severity: 'error', target: '' },
			{ code: 'ZMOCK_MSG/033', message: CAUSE, severity: 'error', target: 'CustomerID' },
			{ code: 'ZMOCK_MSG/010', message: WARNING, severity: 'warning', target: '' },
		]);
	});

	it('reads the V4 severity annotation and keeps a missing target as null', () => {
		expect(normalizeHttpError(httpError(400, v4Body)).sapMessages).toEqual([
			{ code: 'ZMOCK_MSG/034', message: MAIN, severity: 'error', target: null },
			{ code: 'ZMOCK_MSG/033', message: CAUSE, severity: 'error', target: 'CustomerID' },
			{ code: 'ZMOCK_MSG/010', message: WARNING, severity: 'warning', target: null },
		]);
	});

	it('skips entries without text, caps the list and sets nothing without an OData container', () => {
		const details = Array.from({ length: 80 }, (_, i) => ({
			code: `C/${i}`,
			message: `text ${i}`,
		}));
		const list = normalizeHttpError(
			httpError(400, {
				error: { code: 'X', message: 'main', details: [{ code: 'EMPTY' }, ...details] },
			}),
		).sapMessages;
		expect(list).toHaveLength(50);
		expect(list?.map((entry) => entry.code).slice(0, 3)).toEqual(['X', 'C/0', 'C/1']);
		expect(
			normalizeHttpError(httpError(500, { fault: { faultstring: 'quota' } })).sapMessages,
		).toBeUndefined();
		expect(normalizeHttpError(new Error('ECONNREFUSED')).sapMessages).toBeUndefined();
	});

	it('masks credentials in message texts and targets', () => {
		const list = normalizeHttpError(
			httpError(400, {
				error: {
					code: 'X',
					message: 'failed password=secret1',
					details: [{ code: 'Y', message: 'm', target: 'token=abc' }],
				},
			}),
		).sapMessages;
		expect(JSON.stringify(list)).not.toMatch(/secret1|abc/);
	});
});

describe('title and hints of errors with a SAP code', () => {
	it('names the code for a Gateway framework 404 and gives key hints, no function hints', () => {
		const error = thrown(() =>
			ODataErrorHandler.handleApiError(
				httpError(404, {
					error: {
						code: '/IWBEP/CM_MGW_RT/020',
						message: { value: "Resource not found for segment 'Customer'" },
					},
				}),
				node,
				{ operation: 'GET', resource: "/Customers('ZZNOX')" },
			),
		);
		expect(error.message).toBe(
			"SAP Error (/IWBEP/CM_MGW_RT/020): Resource not found for segment 'Customer'",
		);
		expect(error.httpStatusCode).toBe(404);
		expect(error.description).toContain("The entity with key 'ZZNOX' does not exist");
		expect(String(error.description)).not.toMatch(/function import|function module|BAPI/i);
	});

	it('gives the 400 hints for a Gateway framework code on create', () => {
		const error = thrown(() =>
			ODataErrorHandler.handleApiError(
				httpError(400, {
					error: {
						code: '/IWBEP/CM_V4S_RUN/000',
						message: 'Unspecified provider error occurred.',
						details: [],
					},
				}),
				node,
				{ operation: 'POST', resource: '/Customers' },
			),
		);
		expect(error.message).toBe(
			'SAP Error (/IWBEP/CM_V4S_RUN/000): Unspecified provider error occurred.',
		);
		expect(error.description).toContain('Malformed entity key format');
		expect(String(error.description)).not.toMatch(/function import|BAPI/i);
	});

	it('keeps the function title and hints for BAPI_ERROR', () => {
		const error = thrown(() =>
			ODataErrorHandler.handleApiError(
				httpError(500, { error: { code: 'BAPI_ERROR', message: 'Function failed' } }),
				node,
				{},
			),
		);
		expect(error.message).toBe('SAP Function Error: Function failed');
		expect(error.description).toContain('Incorrect function import name');
	});

	it('names the code for type mismatches and keeps their hints', () => {
		const error = thrown(() =>
			ODataErrorHandler.handleApiError(
				httpError(400, { error: { code: 'SY/TYPE_MISMATCH', message: 'Wrong type' } }),
				node,
				{},
			),
		);
		expect(error.message).toBe('SAP Error (SY/TYPE_MISMATCH): Wrong type');
		expect(error.description).toContain('does not match the expected type');
	});

	it('uses the generic SAP hint when the status has none', () => {
		const error = thrown(() =>
			ODataErrorHandler.handleApiError(
				httpError(409, { error: { code: 'ZC/001', message: 'Conflict' } }),
				node,
				{},
			),
		);
		expect(error.message).toBe('SAP Error (ZC/001): Conflict');
		expect(error.description).toContain('/IWFND/ERROR_LOG');
	});

	it('keeps the CSRF fetch failure first', () => {
		const failure = normalizeHttpError(
			httpError(403, {
				error: { code: '/IWBEP/CM_MGW_RT/031', message: 'CSRF token validation failed' },
			}),
		);
		failure.csrfFetchFailure = 'HTTP 307';
		const error = thrown(() => ODataErrorHandler.handleApiError(failure, node, {}));
		expect(error.message).toMatch(/^Write Rejected - CSRF token fetch failed/);
	});

	it('lists the further messages in the description, untruncated, and attaches the list', () => {
		const long = Array.from({ length: 6 }, (_, i) => ({
			code: `ZL/${i}`,
			message: `${'detail '.repeat(20)}${i}`,
			severity: 'error',
			target: '',
		}));
		const body = {
			error: {
				...v2Body.error,
				innererror: { errordetails: [...v2Body.error.innererror.errordetails, ...long] },
			},
		};
		const error = thrown(() =>
			ODataErrorHandler.handleApiError(httpError(400, body), node, {
				operation: 'POST',
				resource: '/Customers',
			}),
		);
		expect(error.message).toBe(`SAP Error (ZMOCK_MSG/034): ${MAIN}`);
		const description = String(error.description);
		expect(description).toContain(
			`Further SAP messages:\n- ZMOCK_MSG/033 (error, CustomerID): ${CAUSE}\n- ZMOCK_MSG/010 (warning): ${WARNING}`,
		);
		expect(description).toContain('ZL/5 (error): ');
		expect(description).not.toContain('[truncated]');
		expect(
			description.match(new RegExp(MAIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')),
		).toHaveLength(1);
		expect((error.sapMessages as unknown[]).length).toBe(9);
	});

	it('attaches the list to the generic error without status hints', () => {
		const error = thrown(() =>
			ODataErrorHandler.handleApiError(
				httpError(409, {
					error: { message: 'No code', details: [{ code: 'D/1', message: 'detail' }] },
				}),
				node,
				{},
			),
		);
		expect(error).toBeInstanceOf(NodeApiError);
		expect(error.sapMessages).toEqual([
			{ code: '', message: 'No code', severity: 'error', target: null },
			{ code: 'D/1', message: 'detail', severity: null, target: null },
		]);
		expect(error.description).toContain('- D/1: detail');
	});
});

type OnError = 'continueErrorOutput' | 'continueRegularOutput' | undefined;

function contextFor(
	request: Mock,
	parameters: Record<string, unknown>,
	onError: OnError,
	continueOnFail: boolean,
) {
	const data: Record<string, Record<string, unknown>> = {};
	const all: Record<string, unknown> = {
		resource: 'entity',
		operation: 'create',
		servicePath: '/sap/opu/odata/sap/ZMOCK_SRV',
		entitySet: 'Customers',
		data: '{"ID":"ZZ032"}',
		options: {},
		advancedOptions: { odataVersion: 'v2' },
		authentication: 'sapODataApi',
		...parameters,
	};
	return {
		getInputData: () => [{ json: { key: 'a' } }],
		getCredentials: vi.fn().mockResolvedValue({
			host: 'https://sap.example.com',
			authentication: 'basicAuth',
			username: 'test-user',
			password: 'test-password',
		}),
		getNode: () => ({ ...node, parameters: all, onError }),
		getNodeParameter: (name: string, _index: number, fallback: unknown) => all[name] ?? fallback,
		getWorkflowStaticData: (scope: string) => (data[scope] ??= {}),
		continueOnFail: () => continueOnFail,
		helpers: {
			httpRequestWithAuthentication: (_type: string, options: unknown) => request(options),
		},
		logger: { warn: vi.fn(), debug: vi.fn() },
	} as unknown as IExecuteFunctions;
}

// CSRF token fetch succeeds; the business request fails with the given body
const failingWrite = (
	status: number,
	body: unknown,
	match: (url: string, method: string) => boolean,
	metadata?: string,
) =>
	vi.fn(async (options: { url: string; method: string }) => {
		if (options.method === 'GET' && /\/$/.test(options.url.split('?')[0])) {
			return { headers: { 'x-csrf-token': 'tok' }, body: {} };
		}
		if (metadata && options.url.includes('$metadata') && !match(options.url, options.method)) {
			return metadata;
		}
		return match(options.url, options.method)
			? await Promise.reject(httpError(status, body))
			: await Promise.resolve({ d: {} });
	});

describe('error items and error view of the node', () => {
	// A write reads $metadata too; no test may see the lookup result of another
	beforeEach(() => MetadataSchemaCache.clear());
	const create = () => failingWrite(400, v2Body, (_url, method) => method === 'POST');
	const EXPECTED = [
		{ code: 'ZMOCK_MSG/034', message: MAIN, severity: 'error', target: '' },
		{ code: 'ZMOCK_MSG/033', message: CAUSE, severity: 'error', target: 'CustomerID' },
		{ code: 'ZMOCK_MSG/010', message: WARNING, severity: 'warning', target: '' },
	];

	it('puts the list flat into the Continue on Fail item and leaves error unchanged', async () => {
		const [items] = await new SapOData().execute.call(
			contextFor(create(), {}, 'continueRegularOutput', true),
		);
		expect(items[0].json).toMatchObject({
			statusCode: 400,
			sapErrorCode: 'ZMOCK_MSG/034',
			sapMessages: EXPECTED,
		});
		expect(items[0].json.error).toBe(`SAP Error (ZMOCK_MSG/034): ${MAIN}`);
	});

	it('puts the list under details on the error output', async () => {
		const [items] = await new SapOData().execute.call(
			contextFor(create(), {}, 'continueErrorOutput', true),
		);
		expect(items[0].json.sapMessages).toBeUndefined();
		expect(items[0].json.details).toMatchObject({ statusCode: 400, sapMessages: EXPECTED });
		expect(Object.keys(items[0].json).sort()).toEqual(['details', 'error']);
	});

	it('passes hints and further messages to the n8n error view and keeps the message', async () => {
		const error = (await new SapOData().execute
			.call(contextFor(create(), {}, undefined, false))
			.catch((e: unknown) => e)) as NodeApiError;
		expect(error).toBeInstanceOf(NodeApiError);
		expect(error.message).toBe(`Item 0: entity/create - SAP Error (ZMOCK_MSG/034): ${MAIN}`);
		expect(error.description).toContain(CAUSE);
		expect(error.description).toContain(WARNING);
		expect(error.description).toContain('Common causes:');
		expect(error.description).not.toMatch(/function import/i);
	});

	it('adds function import hints when the function call itself fails', async () => {
		const request = failingWrite(
			400,
			{ error: { code: '/IWBEP/CM_V4S_RUN/000', message: 'Unspecified provider error occurred.' } },
			(url) => url.includes('GetCustomerCount'),
			'<Schema Namespace="X"><EntityContainer><FunctionImport Name="GetCustomerCount" m:HttpMethod="GET"/></EntityContainer></Schema>',
		);
		const error = (await new SapOData().execute
			.call(
				contextFor(
					request,
					{
						resource: 'functionImport',
						operation: 'functionImport',
						functionName: 'GetCustomerCount',
						functionParameters: '{"country":"DE"}',
					},
					undefined,
					false,
				),
			)
			.catch((e: unknown) => e)) as NodeApiError;
		expect(error.message).toBe(
			'Item 0: functionImport/functionImport - SAP Error (/IWBEP/CM_V4S_RUN/000): Unspecified provider error occurred.',
		);
		expect(error.description).toMatch(/Function import or action call/);
	});

	// The node takes the HTTP method from $metadata, and the call hints help
	// with a 400 or 404 only
	it.each([
		[400, true],
		[404, true],
		[401, false],
		[428, false],
	])('gives a failed call with status %i the call hints: %s', async (status, hinted) => {
		const request = failingWrite(
			status,
			{ error: { code: 'ZMOCK/001', message: 'Call failed' } },
			(url) => url.includes('GetCustomerCount'),
			'<Schema Namespace="X"><EntityContainer><FunctionImport Name="GetCustomerCount" m:HttpMethod="GET"/></EntityContainer></Schema>',
		);
		const error = (await new SapOData().execute
			.call(
				contextFor(
					request,
					{
						resource: 'functionImport',
						operation: 'functionImport',
						functionName: 'GetCustomerCount',
						functionParameters: '{"country":"DE"}',
					},
					undefined,
					false,
				),
			)
			.catch((e: unknown) => e)) as NodeApiError;
		expect(/Function import or action call/.test(String(error.description))).toBe(hinted);
		expect(error.description).not.toMatch(/HTTP method/);
	});

	// The metadata lookup before the call keeps the status and the SAP error
	// code of SAP's answer, as the Metadata operations do
	const functionImportCall = {
		resource: 'functionImport',
		operation: 'functionImport',
		functionName: 'GetCustomerCount',
		functionParameters: '{}',
	};
	const metadataForbidden = () =>
		failingWrite(
			403,
			{ error: { code: '/IWFND/CM_MGW/005', message: 'No authorization' } },
			(url) => url.includes('$metadata'),
		);

	it('gives no function import hints when the metadata lookup before the call fails', async () => {
		const error = (await new SapOData().execute
			.call(contextFor(metadataForbidden(), functionImportCall, undefined, false))
			.catch((e: unknown) => e)) as NodeApiError;
		expect(error).toMatchObject({ httpCode: '403' });
		expect(error.message).toContain('SAP Error (/IWFND/CM_MGW/005)');
		expect(error.description).toContain('/IWFND/CM_MGW/005');
		expect(error.description).not.toMatch(/Function import or action call/);
	});

	it('keeps the status of a failed metadata lookup on the Continue On Fail item', async () => {
		const [items] = await new SapOData().execute.call(
			contextFor(metadataForbidden(), functionImportCall, undefined, true),
		);
		expect(items[0].json).toMatchObject({ statusCode: 403, sapErrorCode: '/IWFND/CM_MGW/005' });
	});
});
