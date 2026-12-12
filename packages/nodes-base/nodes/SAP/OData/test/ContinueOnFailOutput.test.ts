import type { Mock } from 'vitest';
import type { IDataObject, IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { SapOData } from '../SapOData.node';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

type OnError = 'continueErrorOutput' | 'continueRegularOutput' | undefined;

// Post-processing of n8n-core 2.41.4 workflow-execute.js after a node run, in
// call order: handleNodeErrorOutput (only for "Continue (using error output)")
// moves items that set `error` or whose json holds nothing but
// error/message/details to the error output and merges the paired input json
// into them; normalizeNodeErrors then replaces the json of every item that
// sets `error` with { error: message }.
function n8nPostProcess(
	output: INodeExecutionData[],
	input: INodeExecutionData[],
	onError: OnError,
) {
	const items = output.map((item) => ({ ...item, json: { ...item.json } }));
	let main = items;
	let error: INodeExecutionData[] = [];
	if (onError === 'continueErrorOutput') {
		const isError = (item: INodeExecutionData) =>
			Boolean(item.error) ||
			(Boolean(item.json.error) &&
				Object.keys(item.json).every((key) => ['error', 'message', 'details'].includes(key)));
		main = items.filter((item) => !isError(item));
		error = items.filter(isError).map((item) => {
			const paired = input[(item.pairedItem as { item: number }).item];
			return { ...item, json: { ...paired.json, ...item.json } };
		});
	}
	for (const item of [...main, ...error]) {
		if (item.error !== undefined) item.json = { error: item.error.message };
	}
	return { main, error };
}

const pairs = (items: INodeExecutionData[]) =>
	items.map((item) => (item.pairedItem as { item: number }).item);

function contextFor(
	request: Mock,
	parameters: Record<string, unknown>,
	input: string[],
	onError: OnError,
	continueOnFail = true,
) {
	const data: Record<string, Record<string, unknown>> = {};
	const all: Record<string, unknown> = {
		resource: 'entity',
		operation: 'get',
		servicePath: '/odata/test',
		entitySet: 'Customers',
		options: {},
		advancedOptions: { odataVersion: 'v2' },
		authentication: 'sapODataApi',
		...parameters,
	};
	return {
		getInputData: () => input.map((key) => ({ json: { key } })),
		getCredentials: vi.fn().mockResolvedValue({
			host: 'https://sap.example.com',
			authentication: 'basicAuth',
			username: 'test-user',
			password: 'test-password',
		}),
		getNode: () => ({
			id: 'continue-test',
			name: 'SAP OData',
			type: 'sapOData',
			typeVersion: 1,
			position: [0, 0],
			parameters: all,
			onError,
		}),
		getNodeParameter: (name: string, index: number, fallback: unknown) =>
			name === 'entityKey' ? input[index] : (all[name] ?? fallback),
		getWorkflowStaticData: (scope: string) => (data[scope] ??= {}),
		continueOnFail: () => continueOnFail,
		helpers: {
			httpRequestWithAuthentication: (_type: string, options: unknown) => request(options),
		},
		logger: { warn: vi.fn(), debug: vi.fn() },
	} as unknown as IExecuteFunctions;
}

async function run(
	request: Mock,
	parameters: Record<string, unknown>,
	input: string[],
	onError: OnError,
) {
	const context = contextFor(request, parameters, input, onError);
	const [output] = await new SapOData().execute.call(context);
	expect(output.every((item) => item.error === undefined)).toBe(true);
	return n8nPostProcess(output, context.getInputData(), onError);
}

const notFound = Object.assign(new Error('Request failed'), {
	httpCode: '404',
	context: { data: { error: { code: '404', message: { value: 'Not Found' } } } },
});
const KEYS = ["'ALFKI'", "'NOPE1'", "'BSBEV'"];
// The SAP error container as list; a single main message is a list of one
const NOT_FOUND_MESSAGE = { code: '404', message: 'Not Found', severity: 'error', target: null };

describe('Continue on Fail item routing', () => {
	const request = vi.fn(async (options: { url: string }) =>
		options.url.includes("'NOPE1'")
			? await Promise.reject(notFound)
			: await Promise.resolve({ d: { ID: options.url.match(/'(\w+)'/)![1] } }),
	);

	beforeEach(() => {
		request.mockClear();
	});

	it('routes the failed item to the error output with its diagnostics under details', async () => {
		const { main, error } = await run(request, {}, KEYS, 'continueErrorOutput');

		expect(main.map((item) => item.json.ID)).toEqual(['ALFKI', 'BSBEV']);
		expect(pairs(main)).toEqual([0, 2]);
		expect(pairs(error)).toEqual([1]);
		expect(error[0].json).toEqual({
			key: "'NOPE1'",
			error: expect.stringContaining('Not Found'),
			details: {
				statusCode: 404,
				sapErrorCode: '404',
				context: 'Item 1: entity/get',
				sapMessages: [NOT_FOUND_MESSAGE],
			},
		});
		expect(request).toHaveBeenCalledTimes(3);
	});

	it.each(['continueRegularOutput', undefined] as OnError[])(
		'keeps the flat error item on the main output (%s)',
		async (onError) => {
			const { main, error } = await run(request, {}, KEYS, onError);

			expect(error).toHaveLength(0);
			expect(pairs(main)).toEqual([0, 1, 2]);
			expect(main[1].json).toEqual({
				error: expect.stringContaining('Not Found'),
				statusCode: 404,
				sapErrorCode: '404',
				context: 'Item 1: entity/get',
				sapMessages: [NOT_FOUND_MESSAGE],
			});
		},
	);
});

describe('Custom API Call under Continue on Fail', () => {
	const custom = { resource: '__CUSTOM_API_CALL__', operation: 'getAll' };
	const message = 'Custom API Call is not supported by this node';

	it('returns one paired error item per input on the error output without a request', async () => {
		const request = vi.fn();
		const { main, error } = await run(request, custom, ['a', 'b', 'c'], 'continueErrorOutput');

		expect(request).not.toHaveBeenCalled();
		expect(main).toHaveLength(0);
		expect(pairs(error)).toEqual([0, 1, 2]);
		for (const [index, item] of error.entries()) {
			expect(item.json).toEqual({
				key: ['a', 'b', 'c'][index],
				error: message,
				details: { statusCode: null, sapErrorCode: null, context: `Item ${index}: customApiCall` },
			});
		}
	});

	it('returns flat error items on the main output with regular Continue', async () => {
		const request = vi.fn();
		const { main } = await run(request, custom, ['a', 'b', 'c'], 'continueRegularOutput');

		expect(pairs(main)).toEqual([0, 1, 2]);
		expect(main.map((item) => item.json as IDataObject)).toEqual(
			[0, 1, 2].map((index) => ({
				error: message,
				statusCode: null,
				sapErrorCode: null,
				context: `Item ${index}: customApiCall`,
			})),
		);
	});

	it('still throws without Continue on Fail', async () => {
		const request = vi.fn();
		const context = contextFor(request, custom, ['a'], undefined, false);
		await expect(new SapOData().execute.call(context)).rejects.toThrow(message);
		expect(request).not.toHaveBeenCalled();
	});
});
