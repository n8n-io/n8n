import type { IExecuteFunctions } from 'n8n-workflow';
import { resolveServicePath } from '../helpers/ServicePathResolver';

const node = { id: 'path', name: 'SAP OData', type: 'sapOData' };

function execution(servicePath: unknown): IExecuteFunctions {
	return {
		getNode: () => node,
		getNodeParameter: (name: string, _i: number, fallback: unknown) =>
			name === 'servicePath' ? servicePath : fallback,
	} as unknown as IExecuteFunctions;
}

describe('resolveServicePath', () => {
	it.each([
		['/sap/opu/odata/sap/API_BUSINESS_PARTNER/', '/sap/opu/odata/sap/API_BUSINESS_PARTNER'],
		['/sap/opu/odata/sap/ZSRV;v=2/', '/sap/opu/odata/sap/ZSRV;v=2'],
		['/odata/v4/catalog', '/odata/v4/catalog'],
	])('accepts %s', (given, expected) => {
		expect(resolveServicePath(execution({ mode: 'path', value: given }))).toBe(expected);
	});

	it.each([
		'/service/Rows?sap-client=200&unused=/',
		'/service/?sap-client=200/',
		'/service/#fragment/',
		'/sap/opu/odata/sap/API X/',
	])('rejects %s before any request', (given) => {
		expect(() =>
			resolveServicePath(execution({ mode: 'path', value: given }), undefined, 2),
		).toThrow('Service path must not contain ?, &, # or whitespace');
	});

	it('uses an explicit path as given', () => {
		expect(resolveServicePath(execution(null), '/sap/opu/odata/IWFND/CATALOGSERVICE;v=2/')).toBe(
			'/sap/opu/odata/IWFND/CATALOGSERVICE;v=2',
		);
	});
});

describe('resolveServicePath edge cases', () => {
	it.each(['/service/?x=1', '/service#frag', '/my service'])(
		'checks an explicit path %s like a path from the node',
		(given) => {
			expect(() => resolveServicePath(execution(null), given, 3)).toThrow(
				'Service path must not contain ?, &, # or whitespace',
			);
		},
	);

	it.each([
		['', ''],
		['/', ''],
	])('still allows the explicit service root %j', (given, expected) => {
		expect(resolveServicePath(execution(null), given)).toBe(expected);
	});

	it.each(['/sap/opu/odata/sap', '/sap/opu/odata/sap/', '/sap/opu/odata/sap//'])(
		'names a missing service for the Gateway root %s',
		(given) => {
			expect(() => resolveServicePath(execution({ mode: 'path', value: given }))).toThrow(
				'No service selected',
			);
		},
	);

	// n8n returns the null fallback for a missing parameter instead of throwing
	it('names a missing service when the parameter is not set', () => {
		const context = {
			getNode: () => node,
			getNodeParameter: (_name: string, _i: number, fallback: unknown) => fallback,
		} as unknown as IExecuteFunctions;
		expect(() => resolveServicePath(context)).toThrow('No service selected');
	});

	it('passes a failing expression through instead of calling the Gateway root', () => {
		const context = {
			getNode: () => node,
			getNodeParameter: () => {
				throw new Error('Referenced node not found');
			},
		} as unknown as IExecuteFunctions;
		expect(() => resolveServicePath(context)).toThrow('Referenced node not found');
	});
});
