import type { IDataObject } from 'n8n-workflow';
import { buildCsrfTokenRequest, buildRequestOptions } from '../transport/RequestBuilder';
import type { ISapOdataCredentials } from '../types';

// n8n passes an object body to the HTTP client only when it has keys.
// An empty JSON payload therefore goes out as the string {} for the methods
// whose body is the payload; callables with URL parameters send no body.
const HOST = 'https://sap.example.test';
const ROOT = '/sap/opu/odata/sap/API_PURCHASEORDER_PROCESS_SRV';
const node = {
	id: 'eb',
	name: 'SAP OData',
	type: 'sapOData',
	typeVersion: 1,
	position: [0, 0] as [number, number],
	parameters: {},
};
const credentials: ISapOdataCredentials = {
	host: HOST,
	authentication: 'basicAuth',
	username: 'u',
	password: 'p',
};

function build(
	method: string,
	body: IDataObject | undefined = {},
	options: IDataObject = {},
	extra: Partial<ISapOdataCredentials> = {},
) {
	return buildRequestOptions({
		method,
		resource: 'A_PurchaseOrder',
		host: HOST,
		servicePath: ROOT,
		credentials: { ...credentials, ...extra },
		body,
		options,
		node,
	});
}

describe('empty object bodies in the request builder', () => {
	it.each(['POST', 'PUT', 'PATCH', 'MERGE'])('sends {} as the string body for %s', (method) => {
		const options = build(method);
		expect(options.body).toBe('{}');
		expect(options.json).toBe(true);
		expect(options.headers?.['Content-Type']).toBe('application/json');
	});

	it('keeps a filled body as an object', () => {
		expect(build('POST', { Name: 'x' }).body).toEqual({ Name: 'x' });
	});

	it('leaves GET, DELETE and the token fetch without a string body', () => {
		expect(build('GET').body).toEqual({});
		expect(build('DELETE').body).toEqual({});
		expect(build('DELETE').json).toBe(false);
		expect(buildCsrfTokenRequest(HOST, ROOT, credentials, node)).not.toHaveProperty('body');
	});

	it('does not touch arrays, class instances or json: false bodies', () => {
		expect(build('POST', [] as unknown as IDataObject).body).toEqual([]);
		class Payload {}
		const instance = new Payload() as unknown as IDataObject;
		expect(build('POST', instance).body).toBe(instance);
		expect(build('POST', {}, { json: false }).body).toEqual({});
	});

	it('applies the rule to the final options, after option overrides', () => {
		expect(build('POST', { Name: 'x' }, { body: {} }).body).toBe('{}');
		expect(build('POST', {}, { body: { Name: 'y' } }).body).toEqual({ Name: 'y' });
	});

	it('requires a JSON content type and ignores the casing of the header', () => {
		expect(
			build('POST', {}, {}, { customHeaders: '{"Content-Type": "application/json;charset=utf-8"}' })
				.body,
		).toBe('{}');
		expect(build('POST', {}, { headers: { 'content-type': 'text/plain' } }).body).toEqual({});
	});
});
