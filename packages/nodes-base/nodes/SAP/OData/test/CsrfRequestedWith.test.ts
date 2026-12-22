import type { IDataObject, IExecuteFunctions, IHttpRequestOptions } from 'n8n-workflow';
import { sapODataApiRequest } from '../transport/SapRequest';
import { buildCsrfTokenRequest, buildRequestOptions } from '../transport/RequestBuilder';
import { normalizeHttpError } from '../helpers/HttpStatus';
import type { ISapOdataCredentials } from '../types';
import { rejection } from './rejection';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

// Some SAP services answer the token fetch with 200 and no token and
// protect writes with the X-Requested-With header instead. A write without it
// fails with a plain-text 403 "X-CSRF validation failed as X-REQUESTED-WITH
// request header is missing".
const ROOT = '/sap/opu/odata/sap/API_PURCHASEORDER_PROCESS_SRV';
const GATEWAY = 'https://cal.example.test';
const REJECTION = 'X-CSRF validation failed as X-REQUESTED-WITH request header is missing';
const NO_AUTH = {
	error: { code: '/IWBEP/CM_MGW_RT/026', message: { lang: 'en', value: 'No authorization' } },
};

interface Recorded {
	method: string;
	path: string;
	headers: Record<string, string>;
}
interface Reply {
	status: number;
	headers?: Record<string, string | string[]>;
	body?: IDataObject | string;
}

type Mode =
	| 'requestedWith'
	| 'alwaysRejects'
	| 'noAuthorization'
	| 'tokenThenNone'
	| 'noneThenRequired';

/** Gateway in the shapes under test; `tokenThenNone` issues a token
 * once, rejects it with Required and issues none on renewal;
 * `noneThenRequired` issues none and rejects the write with Required */
function gateway(mode: Mode) {
	const requests: Recorded[] = [];
	let fetches = 0;
	const handle = (method: string, path: string, headers: Record<string, string>): Reply => {
		requests.push({ method, path, headers });
		if (path === `${ROOT}/` && headers['x-csrf-token'] === 'Fetch') {
			fetches++;
			const headersOut: Record<string, string | string[]> = {
				'set-cookie': ['SAP_SESSIONID_CAL_100=session; path=/; HttpOnly'],
			};
			if (mode === 'tokenThenNone' && fetches === 1) headersOut['x-csrf-token'] = 'TOKEN-1';
			return { status: 200, headers: headersOut, body: {} };
		}
		if (method !== 'POST') return { status: 404 };
		if (mode === 'tokenThenNone' || mode === 'noneThenRequired') {
			return {
				status: 403,
				headers: { 'x-csrf-token': 'Required' },
				body: { error: { code: 'CSRF', message: 'CSRF token validation failed' } },
			};
		}
		if (mode === 'noAuthorization') return { status: 403, body: NO_AUTH };
		const marker = Object.keys(headers).find((name) => name === 'x-requested-with');
		if (mode === 'alwaysRejects' || !marker || !headers[marker]) {
			return { status: 403, headers: { 'content-type': 'text/plain' }, body: REJECTION };
		}
		return { status: 201, body: { PurchaseOrder: '4500000001' } };
	};
	return { requests, handle };
}

function httpRequestVia(sap: ReturnType<typeof gateway>) {
	return async (options: IHttpRequestOptions): Promise<unknown> => {
		const target = new URL(options.url);
		const headers = Object.fromEntries(
			Object.entries(options.headers ?? {}).map(([name, value]) => [
				name.toLowerCase(),
				String(value),
			]),
		);
		const reply = sap.handle(options.method ?? 'GET', target.pathname, headers);
		if (reply.status >= 300) {
			// n8n wraps the AxiosError as cause; the text body stays a string
			const axiosError = Object.assign(
				new Error(`Request failed with status code ${reply.status}`),
				{
					response: { status: reply.status, headers: reply.headers ?? {}, data: reply.body },
				},
			);
			throw Object.assign(new Error(`Request failed with status code ${reply.status}`), {
				httpCode: String(reply.status),
				cause: axiosError,
			});
		}
		return options.returnFullResponse
			? { statusCode: reply.status, headers: reply.headers ?? {}, body: reply.body }
			: reply.body;
	};
}

function contextFor(sap: ReturnType<typeof gateway>, customHeaders?: string) {
	const data: Record<string, IDataObject> = {};
	const debug = vi.fn();
	const httpRequest = httpRequestVia(sap);
	const context = {
		getCredentials: vi.fn().mockResolvedValue({
			host: GATEWAY,
			authentication: 'basicAuth',
			username: 'test-user',
			password: 'test-password',
			sapClient: '100',
		}),
		getNode: () => ({
			id: 'csrf-xrw',
			name: 'SAP OData',
			type: 'sapOData',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		}),
		getNodeParameter: (name: string, _index: number, fallback: unknown) =>
			name === 'advancedOptions'
				? { odataVersion: 'v2', customHeaders }
				: name === 'servicePath'
					? ROOT
					: name === 'authentication'
						? 'sapODataApi'
						: fallback,
		getWorkflowStaticData: (scope: string) => (data[scope] ??= {}),
		helpers: {
			httpRequestWithAuthentication: async (_type: string, options: IHttpRequestOptions) =>
				await httpRequest(options),
		},
		logger: { warn: vi.fn(), debug },
	} as unknown as IExecuteFunctions;
	return { context, debug };
}

describe('writes to a service that issues no CSRF token', () => {
	it('sends X-Requested-With on the write, without a token, and creates the entity', async () => {
		const sap = gateway('requestedWith');
		const { context, debug } = contextFor(sap);

		await expect(
			sapODataApiRequest.call(context, 'POST', '/A_PurchaseOrder', { PurchaseOrderType: 'NB' }),
		).resolves.toEqual({ PurchaseOrder: '4500000001' });

		expect(sap.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
			`GET ${ROOT}/`,
			`POST ${ROOT}/A_PurchaseOrder`,
		]);
		const [fetch, write] = sap.requests;
		expect(fetch.headers).not.toHaveProperty('x-requested-with');
		expect(write.headers['x-requested-with']).toBe('X');
		expect(write.headers).not.toHaveProperty('x-csrf-token');
		expect(write.headers.cookie).toContain('SAP_SESSIONID_CAL_100=session');
		expect(debug).toHaveBeenCalledWith(expect.stringContaining('issued no CSRF token'));
	});

	it('lets a credential custom header set its own X-Requested-With value', async () => {
		const sap = gateway('requestedWith');
		const { context } = contextFor(sap, '{"X-Requested-With": "XMLHttpRequest"}');

		await sapODataApiRequest.call(context, 'POST', '/A_PurchaseOrder', {
			PurchaseOrderType: 'NB',
		});

		const write = sap.requests[1];
		expect(write.headers['x-requested-with']).toBe('XMLHttpRequest');
		expect(Object.keys(write.headers).filter((name) => name === 'x-requested-with')).toHaveLength(
			1,
		);
	});

	it('names the CSRF rejection with the server text and does not replay the write', async () => {
		const sap = gateway('alwaysRejects');
		const { context } = contextFor(sap);

		const error = await rejection(sapODataApiRequest.call(context, 'POST', '/A_PurchaseOrder', {}));

		expect(error).toMatchObject({ httpStatusCode: 403 });
		expect(error.message).toBe(`Write Rejected - CSRF validation failed: ${REJECTION}`);
		expect(error.message).not.toContain('Missing SAP Authorizations');
		expect(error.description).toContain('Server Message: X-CSRF validation failed');
		expect(error.description).toContain('the service issued none');
		expect(sap.requests.map((r) => r.method)).toEqual(['GET', 'POST']);
	});

	it('keeps the authorization title for a 403 with an OData body and only notes the missing token', async () => {
		const sap = gateway('noAuthorization');
		const { context } = contextFor(sap);

		const error = await rejection(sapODataApiRequest.call(context, 'POST', '/A_PurchaseOrder', {}));

		expect(error).toMatchObject({ httpStatusCode: 403, sapErrorCode: '/IWBEP/CM_MGW_RT/026' });
		expect(error.message).toBe('SAP Error (/IWBEP/CM_MGW_RT/026): No authorization');
		expect(error.description).toContain('Missing authorization objects');
		expect(error.description).toContain('the service issued none');
		expect(sap.requests.map((r) => r.method)).toEqual(['GET', 'POST']);
	});

	it('fetches once per session, not once per write, when the service issues no token', async () => {
		const sap = gateway('requestedWith');
		const { context } = contextFor(sap);

		for (const type of ['NB', 'FO']) {
			await sapODataApiRequest.call(context, 'POST', '/A_PurchaseOrder', {
				PurchaseOrderType: type,
			});
		}

		expect(sap.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
			`GET ${ROOT}/`,
			`POST ${ROOT}/A_PurchaseOrder`,
			`POST ${ROOT}/A_PurchaseOrder`,
		]);
		expect(sap.requests[2].headers['x-requested-with']).toBe('X');
	});

	it('fetches again after a 403 with Required, though the service issued no token before', async () => {
		const sap = gateway('noneThenRequired');
		const { context } = contextFor(sap);

		const error = await rejection(sapODataApiRequest.call(context, 'POST', '/A_PurchaseOrder', {}));

		expect(error.message).toBe(
			'Write Rejected - CSRF validation failed: CSRF token validation failed',
		);
		// Fetch (none), write (Required), renewal fetch (none): no second write
		expect(sap.requests.map((r) => r.method)).toEqual(['GET', 'POST', 'GET']);
	});

	it('recomputes the marker on renewal: a renewal without token is noted, the Required marker names CSRF', async () => {
		const sap = gateway('tokenThenNone');
		const { context } = contextFor(sap);

		const error = await rejection(sapODataApiRequest.call(context, 'POST', '/A_PurchaseOrder', {}));

		expect(error.message).toBe(
			'Write Rejected - CSRF validation failed: CSRF token validation failed',
		);
		expect(error.description).toContain('the service issued none');
		// Fetch (token), write (Required), renewal fetch (no token): no second write
		expect(sap.requests.map((r) => r.method)).toEqual(['GET', 'POST', 'GET']);
		expect(sap.requests[1].headers['x-csrf-token']).toBe('TOKEN-1');
		expect(sap.requests[1].headers).not.toHaveProperty('x-requested-with');
	});
});

describe('X-Requested-With in the request builder', () => {
	const node = {
		id: 'rb',
		name: 'SAP OData',
		type: 'sapOData',
		typeVersion: 1,
		position: [0, 0] as [number, number],
		parameters: {},
	};
	const credentials: ISapOdataCredentials = {
		host: GATEWAY,
		authentication: 'basicAuth',
		username: 'u',
		password: 'p',
	};
	const build = (
		method: string,
		csrfToken?: string,
		extra: Partial<ISapOdataCredentials> = {},
		options: IDataObject = {},
	) =>
		buildRequestOptions({
			method,
			resource: 'A_PurchaseOrder',
			host: GATEWAY,
			servicePath: ROOT,
			credentials: { ...credentials, ...extra },
			csrfToken,
			node,
			options,
		}).headers as Record<string, string>;

	it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'MERGE'])(
		'adds the header to %s without a token',
		(method) => {
			expect(build(method)['x-requested-with']).toBe('X');
		},
	);

	it('does not add it with a token, on GET, or on the token fetch', () => {
		expect(build('POST', 'TOKEN')).not.toHaveProperty('x-requested-with');
		expect(build('GET')).not.toHaveProperty('x-requested-with');
		expect(buildCsrfTokenRequest(GATEWAY, ROOT, credentials, node).headers).not.toHaveProperty(
			'x-requested-with',
		);
	});

	it('replaces the header case-insensitively for custom and option headers', () => {
		const custom = build('POST', undefined, { customHeaders: '{"X-Requested-With": "Custom"}' });
		expect(Object.keys(custom).filter((name) => name.toLowerCase() === 'x-requested-with')).toEqual(
			['x-requested-with'],
		);
		expect(custom['x-requested-with']).toBe('Custom');

		const option = build('POST', undefined, {}, { headers: { 'X-Requested-With': 'Option' } });
		expect(Object.keys(option).filter((name) => name.toLowerCase() === 'x-requested-with')).toEqual(
			['X-Requested-With'],
		);
		expect(option['X-Requested-With']).toBe('Option');
	});
});

describe('plain-text 403 bodies at the transport boundary', () => {
	const failure = (status: number, data: unknown) => ({
		httpCode: String(status),
		message: 'Request failed',
		cause: { response: { status, data } },
	});

	it('keeps a one-line text body of a 403 and recognizes the CSRF rejection', () => {
		const result = normalizeHttpError(failure(403, REJECTION));
		expect(result.upstreamMessage).toBe(REJECTION);
		expect(result.csrfRejection).toBe(REJECTION);
	});

	it('reads the text from context.data and response.body as well', () => {
		expect(
			normalizeHttpError({ httpCode: '403', message: 'x', context: { data: REJECTION } })
				.upstreamMessage,
		).toBe(REJECTION);
		expect(
			normalizeHttpError({
				httpCode: '403',
				message: 'x',
				response: { body: 'Forbidden by policy' },
			}).upstreamMessage,
		).toBe('Forbidden by policy');
		expect(
			normalizeHttpError({
				httpCode: '403',
				message: 'x',
				response: { body: 'Forbidden by policy' },
			}).csrfRejection,
		).toBeUndefined();
	});

	it('drops markup, multi-line bodies, other statuses and empty text', () => {
		expect(
			normalizeHttpError(failure(403, '<html><body>Forbidden</body></html>')).upstreamMessage,
		).toBeUndefined();
		expect(
			normalizeHttpError(failure(403, 'Forbidden <b>here</b>')).upstreamMessage,
		).toBeUndefined();
		expect(normalizeHttpError(failure(403, 'line one\nline two')).upstreamMessage).toBeUndefined();
		expect(normalizeHttpError(failure(403, '   ')).upstreamMessage).toBeUndefined();
		expect(normalizeHttpError(failure(500, REJECTION)).upstreamMessage).toBeUndefined();
		expect(normalizeHttpError(failure(400, 'Bad request text')).upstreamMessage).toBeUndefined();
	});

	it('masks the text before bounding it to 300 characters', () => {
		const secret = 'https://user:topsecretpassword@sap.example.test/path';
		const padded = `${'x'.repeat(290)} ${secret}`;
		const result = normalizeHttpError(failure(403, padded));
		expect(result.upstreamMessage).toBeDefined();
		expect(result.upstreamMessage).not.toContain('topsecretpassword');
		expect(result.upstreamMessage).toMatch(/^x{290} \S*\.\.\. \[truncated\]$/);
		expect(result.upstreamMessage!.length).toBeLessThanOrEqual(300 + '... [truncated]'.length);
		expect(normalizeHttpError(failure(403, 'y'.repeat(4001))).upstreamMessage).toBeUndefined();
	});

	it('prefers the structured SAP message over text found on another error link', () => {
		const result = normalizeHttpError({
			httpCode: '403',
			message: 'x',
			context: { data: NO_AUTH },
			cause: { response: { status: 403, data: REJECTION } },
		});
		expect(result.sapMessage).toBe('No authorization');
		expect(result.upstreamMessage).toBe(REJECTION);
	});
});
