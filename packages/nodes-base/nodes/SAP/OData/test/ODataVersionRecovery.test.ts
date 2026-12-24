import type { Mock } from 'vitest';
import type { IExecuteFunctions } from 'n8n-workflow';
import { ODataVersionHelper } from '../helpers/ODataVersionHelper';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';
import { resolveSchema } from '../transport/MetadataLoader';
import { sapODataApiRequest } from '../transport/SapRequest';

vi.mock('../transport/SapRequest', async () => ({
	...(await vi.importActual<Record<string, unknown>>('../transport/SapRequest')),
	sapODataApiRequest: vi.fn(),
}));

// Auto-Detect reads the version from the $metadata document in the schema
// cache, the same download the type conversion and the key types use.
const request = sapODataApiRequest as Mock;

const v2Metadata = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata">
<edmx:DataServices m:DataServiceVersion="2.0">
<Schema Namespace="ZSRV" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
<EntityType Name="Item"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.String" Nullable="false"/></EntityType>
<EntityContainer Name="C" m:IsDefaultEntityContainer="true"><EntitySet Name="Items" EntityType="ZSRV.Item"/></EntityContainer>
</Schema>
</edmx:DataServices>
</edmx:Edmx>`;

const v4Metadata = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
<edmx:DataServices>
<Schema Namespace="Shop" xmlns="http://docs.oasis-open.org/odata/ns/edm">
<EntityType Name="Item"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32" Nullable="false"/></EntityType>
<EntityContainer Name="C"><EntitySet Name="Items" EntityType="Shop.Item"/></EntityContainer>
</Schema>
</edmx:DataServices>
</edmx:Edmx>`;

function context(servicePath = '/odata/v4/zmock/', version = 'auto'): IExecuteFunctions {
	return {
		getCredentials: vi.fn().mockResolvedValue({
			host: 'https://sap.example.com',
			authentication: 'basicAuth',
			username: 'user',
		}),
		getNodeParameter: vi.fn((name: string, _index: number, fallback: unknown) =>
			name === 'advancedOptions'
				? { odataVersion: version }
				: name === 'servicePath'
					? servicePath
					: fallback,
		),
		getNode: () => ({
			name: 'SAP OData',
			credentials: { sapODataApi: { id: 'cred-1', name: 'SAP' } },
		}),
		logger: { debug: vi.fn(), warn: vi.fn() },
	} as unknown as IExecuteFunctions;
}

const version = async (ctx: IExecuteFunctions, servicePath?: string) =>
	await ODataVersionHelper.getODataVersion(ctx, servicePath);

beforeEach(() => {
	request.mockReset();
	MetadataSchemaCache.clear();
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('OData version from the schema cache', () => {
	it.each([
		['v2', v2Metadata],
		['v4', v4Metadata],
	])('reads %s from the Version of $metadata', async (expected, metadata) => {
		request.mockResolvedValue(metadata);
		expect(await version(context())).toBe(expected);
	});

	it('downloads $metadata once and shares it with the type conversion', async () => {
		request.mockResolvedValue(v4Metadata);
		const ctx = context();
		expect(await version(ctx)).toBe('v4');
		expect(await version(ctx)).toBe('v4');
		expect(await resolveSchema(ctx, 0)).not.toBeNull();
		expect(request).toHaveBeenCalledTimes(1);
	});

	it('does not download again when the schema cache already holds the document', async () => {
		// As after the editor dropdowns or the Get Metadata operation
		const ctx = context();
		await MetadataSchemaCache.storeXml(ctx, v4Metadata, 0);
		expect(await version(ctx)).toBe('v4');
		expect(request).not.toHaveBeenCalled();
	});

	it('detects each service on its own, not per host', async () => {
		// The service path is the seventh argument of sapODataApiRequest
		request.mockImplementation(async (...args: unknown[]) =>
			String(args[6]).includes('odata4') ? v4Metadata : v2Metadata,
		);
		expect(await version(context('/sap/opu/odata/sap/V2_SRV/'))).toBe('v2');
		expect(await version(context('/sap/opu/odata4/sap/v4_srv/'))).toBe('v4');
		expect(await version(context('/ignored/'), '/sap/opu/odata4/sap/v4_srv/')).toBe('v4');
	});

	it.each(['v2', 'v4'])('does not read $metadata when the version is set to %s', async (set) => {
		expect(await version(context(undefined, set))).toBe(set);
		expect(request).not.toHaveBeenCalled();
	});

	it('falls back to V2 when $metadata cannot be read, without retrying for every item', async () => {
		const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
		request
			.mockRejectedValueOnce(Object.assign(new Error('Metadata request failed'), { code: 503 }))
			.mockResolvedValue(v4Metadata);
		const ctx = context();
		expect(await version(ctx)).toBe('v2');
		expect(await version(ctx)).toBe('v2');
		expect(request).toHaveBeenCalledTimes(1);

		// The schema cache retries a failed lookup after a minute
		now.mockReturnValue(1_000 + 60_001);
		expect(await version(ctx)).toBe('v4');
		expect(request).toHaveBeenCalledTimes(2);
	});

	it('logs one warning per service when it falls back to V2', async () => {
		request.mockRejectedValue(new Error('Metadata request failed'));
		const ctx = context();
		await version(ctx, '/a/');
		await version(ctx, '/a/');
		await version(ctx, '/b/');
		const { warn } = ctx.logger as unknown as { warn: Mock };
		expect(warn).toHaveBeenCalledTimes(2);
		expect(warn.mock.calls[0][0]).toContain('/a/');
		expect(warn.mock.calls[0][0]).toContain('treated as OData V2');
	});

	it('logs no warning when $metadata is read', async () => {
		request.mockResolvedValue(v2Metadata);
		const ctx = context();
		await version(ctx);
		expect((ctx.logger as unknown as { warn: Mock }).warn).not.toHaveBeenCalled();
	});

	it.each([
		['an HTML sign-in page', '<html>Sign in</html>'],
		['a JSON body', { d: {} }],
		['a document without a Version', v4Metadata.replace(' Version="4.0"', '')],
	])('treats %s as V2', async (_label, response) => {
		request.mockResolvedValue(response);
		expect(await version(context())).toBe('v2');
	});
});
