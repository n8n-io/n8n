import type { IExecuteFunctions, IHttpRequestOptions, ILoadOptionsFunctions } from 'n8n-workflow';

import { getSapConnectionOptions, getSapCredentialInfo } from '../helpers/CredentialResolver';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';
import { sapODataProperties } from '../resources';
import { SapOData } from '../SapOData.node';

describe('connection options per input item', () => {
	beforeEach(() => MetadataSchemaCache.clear());

	it('sends the language and custom header of each item', async () => {
		const languages = ['EN', 'DE'];
		const sent: Array<Record<string, unknown> | undefined> = [];
		const all: Record<string, unknown> = {
			resource: 'entity',
			operation: 'getAll',
			servicePath: '/odata/v4/zmock/',
			entitySet: 'Rows',
			options: {},
			returnAll: false,
			limit: 1,
			authentication: 'sapODataApi',
		};
		const context = {
			getInputData: () => languages.map((language) => ({ json: { language } })),
			getNode: () => ({
				id: 'lang',
				name: 'SAP OData',
				type: 'sapOData',
				typeVersion: 1,
				position: [0, 0],
				parameters: all,
			}),
			getNodeParameter: (name: string, i: number, fallback: unknown) => {
				if (name === 'advancedOptions') {
					return {
						odataVersion: 'v4',
						convertDataTypes: false,
						sapLanguage: languages[i],
						customHeaders: { 'X-Tenant': `tenant-${i}` },
					};
				}
				return name in all
					? all[name]
					: (sapODataProperties.find((p) => p.name === name)?.default ?? fallback);
			},
			getCredentials: vi.fn().mockResolvedValue({
				host: 'https://sap.example.com',
				authentication: 'basicAuth',
				username: 'u',
			}),
			getWorkflowStaticData: () => ({}),
			continueOnFail: () => false,
			helpers: {
				httpRequestWithAuthentication: async (_t: string, o: IHttpRequestOptions) => {
					sent.push(o.headers);
					return { value: [{ ID: 1 }] };
				},
			},
			logger: { warn: vi.fn(), debug: vi.fn() },
		} as unknown as IExecuteFunctions;
		const [items] = await new SapOData().execute.call(context);
		expect(items).toHaveLength(2);
		expect(sent.map((headers) => headers?.['sap-language'])).toEqual(['EN', 'DE']);
		expect(sent.map((headers) => headers?.['x-tenant'])).toEqual(['tenant-0', 'tenant-1']);
	});
});

describe('connection options on the node', () => {
	it('defaults to auto-detect, no language and no custom headers without the parameter', () => {
		const context = {
			getNodeParameter: (_name: string, _i: number, fallback: unknown) => fallback,
		} as unknown as IExecuteFunctions;
		expect(getSapConnectionOptions(context)).toEqual({
			version: 'auto',
			sapLanguage: '',
			customHeaders: undefined,
		});
	});

	it('reads version, language and headers from Advanced Options of an execution context', () => {
		const context = {
			getNodeParameter: (name: string, _i: number, fallback: unknown) =>
				name === 'advancedOptions'
					? { odataVersion: 'v4', sapLanguage: ' DE ', customHeaders: '{"Prefer":"x"}' }
					: fallback,
		} as unknown as IExecuteFunctions;
		expect(getSapConnectionOptions(context)).toEqual({
			version: 'v4',
			sapLanguage: 'DE',
			customHeaders: '{"Prefer":"x"}',
		});
	});

	it('reads the current node parameter in a load options context', () => {
		const context = {
			getCurrentNodeParameter: (name: string) =>
				name === 'advancedOptions' ? { odataVersion: 'v2' } : undefined,
		} as unknown as ILoadOptionsFunctions;
		expect(getSapConnectionOptions(context).version).toBe('v2');
	});

	it('ignores an unknown version value and merges the options into the credentials', async () => {
		const context = {
			getNodeParameter: (name: string, _i: number, fallback: unknown) =>
				name === 'advancedOptions' ? { odataVersion: 'v9', sapLanguage: 'EN' } : fallback,
			getCredentials: vi.fn().mockResolvedValue({
				host: 'https://sap.example.com',
				version: 'v4',
				sapLanguage: 'FR',
			}),
		} as unknown as IExecuteFunctions;
		const { credentials } = await getSapCredentialInfo(context);
		// Values that may still sit on an old credential are not honoured
		expect(credentials.version).toBe('auto');
		expect(credentials.sapLanguage).toBe('EN');
		expect(credentials.host).toBe('https://sap.example.com');
	});
});
