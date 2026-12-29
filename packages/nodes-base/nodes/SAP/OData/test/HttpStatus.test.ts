import {
	extractHttpStatusCode,
	normalizeHttpError,
	sapMessagesFromHeader,
	toSafeErrorPayload,
} from '../helpers/HttpStatus';

// OData V4 sends the messages of a successful request in sap-messages,
// plural, as a JSON array; this is CAP's shape (ODataAdapter sap_messages4)
describe('sapMessagesFromHeader with the V4 sap-messages header', () => {
	const capHeader = JSON.stringify([
		{ code: '', message: 'Ticket put on hold', numericSeverity: 2, target: 'Status' },
		{ code: 'W1', message: 'Customer has open items', numericSeverity: 3 },
	]);

	it('reads the array with the severity of numericSeverity', () => {
		expect(sapMessagesFromHeader({ 'sap-messages': capHeader })).toEqual([
			{ code: '', message: 'Ticket put on hold', severity: 'info', target: 'Status' },
			{ code: 'W1', message: 'Customer has open items', severity: 'warning', target: null },
		]);
	});

	it('reads the header name in any casing', () => {
		expect(sapMessagesFromHeader({ 'SAP-Messages': capHeader })).toHaveLength(2);
	});

	it('returns nothing for an empty array', () => {
		expect(sapMessagesFromHeader({ 'sap-messages': '[]' })).toBeUndefined();
	});
});

describe('extractHttpStatusCode', () => {
	it('extracts numeric statusCode', () => {
		expect(extractHttpStatusCode({ statusCode: 404 })).toBe(404);
	});

	it('extracts string statusCode', () => {
		expect(extractHttpStatusCode({ statusCode: '403' })).toBe(403);
	});

	it('extracts numeric httpCode', () => {
		expect(extractHttpStatusCode({ httpCode: 502 })).toBe(502);
	});

	it('extracts string httpCode (NodeApiError shape)', () => {
		expect(extractHttpStatusCode({ httpCode: '502' })).toBe(502);
	});

	it('extracts response.statusCode', () => {
		expect(extractHttpStatusCode({ response: { statusCode: 429 } })).toBe(429);
	});

	it('extracts response.status', () => {
		expect(extractHttpStatusCode({ response: { status: 500 } })).toBe(500);
	});

	it('prefers statusCode over response fields', () => {
		expect(extractHttpStatusCode({ statusCode: 403, response: { status: 500 } })).toBe(403);
	});

	it('returns undefined for non-numeric httpCode', () => {
		expect(extractHttpStatusCode({ httpCode: 'ENOTFOUND' })).toBeUndefined();
	});

	it('returns undefined for null, undefined and primitives', () => {
		expect(extractHttpStatusCode(null)).toBeUndefined();
		expect(extractHttpStatusCode(undefined)).toBeUndefined();
		expect(extractHttpStatusCode('error')).toBeUndefined();
		expect(extractHttpStatusCode(500)).toBeUndefined();
	});

	it('returns undefined for errors without status fields', () => {
		expect(extractHttpStatusCode(new Error('boom'))).toBeUndefined();
	});

	it('ignores zero and negative values', () => {
		expect(extractHttpStatusCode({ statusCode: 0, httpCode: -1 })).toBeUndefined();
	});
});

describe('transport error normalization', () => {
	it('uses cause.response for Axios errors wrapped by n8n', () => {
		const error = normalizeHttpError({
			cause: {
				code: 'ERR_BAD_REQUEST',
				response: {
					status: 403,
					headers: { 'X-CSRF-Token': ' Required ', 'Set-Cookie': 'sid=secret' },
					data: {
						error: {
							code: '/IWBEP/CM_MGW_RT/031',
							message: { value: 'CSRF token validation failed' },
						},
					},
				},
			},
		});
		expect(error).toMatchObject({
			statusCode: 403,
			csrfRequired: true,
			sapMessage: 'CSRF token validation failed',
		});
		expect(JSON.stringify(error)).not.toContain('secret');
		expect(error).not.toHaveProperty('cause');
	});

	it('follows errorResponse when NodeApiError kept the original error there instead of cause', () => {
		// n8n-workflow stores a plain error object under errorResponse and only
		// an Error instance under cause; some versions lose cause entirely
		const error = normalizeHttpError({
			message: 'Forbidden',
			httpCode: '403',
			errorResponse: {
				statusCode: 403,
				response: { headers: { 'x-csrf-token': 'Required' } },
			},
		});
		expect(error).toMatchObject({ statusCode: 403, csrfRequired: true });

		const plain = normalizeHttpError({
			message: 'Forbidden',
			httpCode: '403',
			errorResponse: {
				statusCode: 403,
				response: { headers: { 'content-type': 'application/json' } },
			},
		});
		expect(plain).toMatchObject({ statusCode: 403, csrfRequired: false });
	});

	it('reads legacy JSON error bodies and object descriptions', () => {
		expect(
			normalizeHttpError({
				statusCode: 400,
				description: { lang: 'en', value: 'Bad filter' },
				error: JSON.stringify({ error: { code: 'BAD_FILTER', message: 'Fix filter' } }),
			}),
		).toMatchObject({
			statusCode: 400,
			description: 'Bad filter',
			sapErrorCode: 'BAD_FILTER',
			sapMessage: 'Fix filter',
		});
	});

	// SAP Gateway answers in XML where the request asked for XML, as $metadata does
	it('reads the code and message of a V2 Gateway XML error body', () => {
		const body =
			'<?xml version="1.0" encoding="utf-8"?><error xmlns="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"><code>/IWFND/MED/170</code><message xml:lang="en">No service found for namespace &apos;&apos;, name &apos;ZFOO_SRV&apos;, version &apos;0001&apos;</message><innererror><transactionid>0A1B</transactionid></innererror></error>';
		expect(
			normalizeHttpError({ statusCode: 403, response: { status: 403, data: body } }),
		).toMatchObject({
			statusCode: 403,
			sapErrorCode: '/IWFND/MED/170',
			sapMessage: "No service found for namespace '', name 'ZFOO_SRV', version '0001'",
		});
	});

	it('reads the code and message of a V4 XML error body with a namespace prefix', () => {
		const body =
			'<m:error xmlns:m="http://docs.oasis-open.org/odata/ns/metadata"><m:code>404</m:code><m:message>Entity set &quot;Foo&quot; not found</m:message></m:error>';
		expect(
			normalizeHttpError({ statusCode: 404, response: { status: 404, data: body } }),
		).toMatchObject({
			sapErrorCode: '404',
			sapMessage: 'Entity set "Foo" not found',
		});
	});

	// Many <message openings without a closing > make the search quadratic;
	// at the time limit the error keeps its status without the SAP text
	it('keeps the status of an XML error body whose message search hits the time limit', () => {
		const body = `<error><code>/IWBEP/CM_MGW_RT/020</code>${'<message '.repeat(53000)}`;
		const start = Date.now();
		const failure = normalizeHttpError({ statusCode: 500, response: { status: 500, data: body } });
		expect(Date.now() - start).toBeLessThan(1000);
		expect(failure).toMatchObject({ statusCode: 500, sapErrorCode: '/IWBEP/CM_MGW_RT/020' });
		expect(failure.sapMessage).toBeUndefined();
	});

	it('terminates on a cyclic cause and rejects partial or non-HTTP status codes', () => {
		const error: Record<string, unknown> = { httpCode: '403oops', statusCode: 999 };
		error.cause = error;
		expect(normalizeHttpError(error).statusCode).toBeUndefined();
		expect(extractHttpStatusCode({ cause: { response: { status: 429 } } })).toBe(429);
	});

	it.each([null, undefined, 12, 'failure'])('handles a non-object rejection (%s)', (error) => {
		expect(() => normalizeHttpError(error)).not.toThrow();
		expect(normalizeHttpError(error).csrfRequired).toBe(false);
	});

	it('sanitizes Basic authorization values and SAP diagnostics', () => {
		const failure = normalizeHttpError({
			message: 'Authorization: Basic secret-basic',
			context: { data: { error: { code: 'BAD_INPUT', message: { value: 'APIKey: secret-api' } } } },
		});
		expect(failure.message).not.toContain('secret-basic');
		expect(failure.sapMessage).not.toContain('secret-api');
	});
});

describe('toSafeErrorPayload', () => {
	it('keeps whitelisted fields', () => {
		const payload = toSafeErrorPayload({
			message: 'fail',
			description: 'desc',
			httpCode: '502',
			statusCode: 502,
			code: 'EFAIL',
		});
		expect(payload).toEqual({
			message: 'fail',
			description: 'desc',
			httpCode: '502',
			statusCode: 502,
			code: 'EFAIL',
		});
	});

	it('drops request config, auth and other unsafe fields', () => {
		const payload = toSafeErrorPayload({
			message: 'fail',
			request: { auth: { username: 'u', password: 'secret' } },
			config: { headers: { Authorization: 'Basic abc' } },
			options: { auth: {} },
			response: { body: {} },
			auth: { password: 'secret' },
		});
		expect(payload).toEqual({ message: 'fail' });
		expect(JSON.stringify(payload)).not.toContain('secret');
	});

	it('drops non-primitive values of whitelisted fields', () => {
		const payload = toSafeErrorPayload({ message: { value: 'nested' }, statusCode: 500 });
		expect(payload).toEqual({ statusCode: 500 });
	});

	it('returns empty object for non-object errors', () => {
		expect(toSafeErrorPayload(null)).toEqual({});
		expect(toSafeErrorPayload('boom')).toEqual({});
	});
});

// A wrapper can carry a generic cause next to the HTTP response under
// errorResponse; both links are read
describe('error chain with a cause and an errorResponse', () => {
	it('keeps the status under errorResponse when a generic cause is present', () => {
		const wrapper = {
			message: 'Request failed',
			cause: new Error('socket hang up'),
			errorResponse: { statusCode: 409, message: 'Conflict' },
		};
		expect(extractHttpStatusCode(wrapper)).toBe(409);
		expect(normalizeHttpError(wrapper).statusCode).toBe(409);
	});

	it('reads a chain of causes in the same order as before', () => {
		const error = { cause: { statusCode: 404, cause: { statusCode: 500 } } };
		expect(extractHttpStatusCode(error)).toBe(404);
	});

	it('stops on a cycle between cause and errorResponse', () => {
		const a: Record<string, unknown> = {};
		const b: Record<string, unknown> = { cause: a, errorResponse: a };
		a.cause = b;
		a.errorResponse = b;
		expect(extractHttpStatusCode(a)).toBeUndefined();
	});
});
