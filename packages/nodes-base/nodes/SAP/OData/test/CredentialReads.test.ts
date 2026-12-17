import type { Mock } from 'vitest';
import type { IExecuteFunctions, ILoadOptionsFunctions } from 'n8n-workflow';
import { SapOData } from '../SapOData.node';
import { sapODataApiRequest } from '../transport/SapRequest';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';
import { CacheManager } from '../helpers/CacheManager';

vi.mock(
	'../transport/SapRequest',
	async () => await (await import('./sapRequestMock')).mockSapRequest(),
);

const request = sapODataApiRequest as Mock;
const HOST = 'https://sap.example.com';
const STORED = { host: HOST, authentication: 'basicAuth', username: 'user', sapClient: '100' };

const V2_METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata">
<edmx:DataServices m:DataServiceVersion="2.0">
<Schema Namespace="ZMOCK_SRV" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
<EntityType Name="Counter"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32" Nullable="false"/><Property Name="Amount" Type="Edm.Decimal"/></EntityType>
<EntityContainer Name="ZMOCK_SRV_Entities" m:IsDefaultEntityContainer="true">
<EntitySet Name="Counters" EntityType="ZMOCK_SRV.Counter"/>
</EntityContainer>
</Schema>
</edmx:DataServices>
</edmx:Edmx>`;

function execution(parameters: Record<string, unknown>, itemCount = 1) {
	const all: Record<string, unknown> = {
		resource: 'entity',
		servicePath: '/service',
		entitySet: 'Counters',
		options: {},
		returnAll: false,
		limit: 50,
		advancedOptions: {},
		...parameters,
	};
	const getCredentials = vi.fn().mockResolvedValue(STORED);
	const ctx = {
		getInputData: () => Array.from({ length: itemCount }, () => ({ json: {} })),
		getNode: () => ({
			id: 'reads',
			name: 'SAP OData',
			type: 'sapOData',
			typeVersion: 1,
			position: [0, 0],
			parameters: all,
			credentials: { sapODataApi: { id: 'cred-1', name: 'SAP' } },
		}),
		getNodeParameter: (name: string, _index: number, fallback: unknown) =>
			name in all ? all[name] : fallback,
		getCredentials,
		continueOnFail: () => false,
		logger: { debug: vi.fn(), warn: vi.fn() },
	} as unknown as IExecuteFunctions;
	return { ctx, getCredentials };
}

const rows = Array.from({ length: 50 }, (_, index) => ({ ID: index, Amount: `${index}.50` }));

beforeEach(() => {
	request.mockReset();
	request.mockImplementation(async (_method: string, resource: string) =>
		resource === '/$metadata' ? V2_METADATA : { d: { results: rows } },
	);
	MetadataSchemaCache.clear();
	CacheManager.clearAllCache();
});

describe('credential reads of one execution', () => {
	it('reads the credential once for Get Many with many rows', async () => {
		const { ctx, getCredentials } = execution({ operation: 'getAll' });
		const [items] = await new SapOData().execute.call(ctx);
		expect(items).toHaveLength(50);
		expect(items[0].json.Amount).toBe(0.5);
		expect(getCredentials).toHaveBeenCalledTimes(1);
	});

	it('looks the schema up once for all rows of a Get Many page', async () => {
		const resolve = vi.spyOn(MetadataSchemaCache, 'resolve');
		const { ctx } = execution({ operation: 'getAll' });
		const [items] = await new SapOData().execute.call(ctx);
		expect(items).toHaveLength(50);
		expect(items[49].json.Amount).toBe(49.5);
		expect(resolve).toHaveBeenCalledTimes(1);
		resolve.mockRestore();
	});

	// A credential field can be an expression that resolves per item
	it('reads the credential once for each input item', async () => {
		const { ctx, getCredentials } = execution({ operation: 'get', entityKey: '11' }, 3);
		await new SapOData().execute.call(ctx);
		expect(getCredentials).toHaveBeenCalledTimes(3);
		expect(getCredentials.mock.calls.map(([, item]) => item)).toEqual([0, 1, 2]);
	});
});

describe('service catalog cache key', () => {
	function editor(credentialId: string, stored: Record<string, unknown> = STORED) {
		return {
			getNode: () => ({
				name: 'SAP OData',
				credentials: { sapODataApi: { id: credentialId, name: 'SAP' } },
			}),
			getCurrentNodeParameter: () => undefined,
			getNodeParameter: (_name: string, _index: number, fallback: unknown) => fallback,
			getCredentials: vi.fn().mockResolvedValue(stored),
		} as unknown as ILoadOptionsFunctions;
	}
	const services = [{ id: 'A', title: 'A', technicalName: 'A', servicePath: '/a/', version: '1' }];

	it('serves a second editor request of the same credential', async () => {
		await CacheManager.setServiceCatalog(editor('cred-1'), services);
		expect(await CacheManager.getServiceCatalog(editor('cred-1'))).toEqual(services);
	});

	it.each([
		['another credential with the same user and host', editor('cred-2')],
		[
			'the same credential after a change of the client',
			editor('cred-1', { ...STORED, sapClient: '200' }),
		],
	])('keeps the catalog apart for %s', async (_label, other) => {
		await CacheManager.setServiceCatalog(editor('cred-1'), services);
		expect(await CacheManager.getServiceCatalog(other)).toBeNull();
	});

	it('Clear Cache drops the catalogs of this connection in every language, not of others', async () => {
		const german = { ...STORED, sapLanguage: 'DE' };
		await CacheManager.setServiceCatalog(editor('cred-1'), services);
		await CacheManager.setServiceCatalog(editor('cred-1', german), services);
		await CacheManager.setServiceCatalog(editor('cred-2'), services);

		const { ctx } = execution({ operation: 'getAll', advancedOptions: { clearCache: true } });
		await new SapOData().execute.call(ctx);

		expect(await CacheManager.getServiceCatalog(editor('cred-1'))).toBeNull();
		expect(await CacheManager.getServiceCatalog(editor('cred-1', german))).toBeNull();
		expect(await CacheManager.getServiceCatalog(editor('cred-2'))).toEqual(services);
	});
});
