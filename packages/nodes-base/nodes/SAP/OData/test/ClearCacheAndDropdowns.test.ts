import type { IExecuteFunctions } from 'n8n-workflow';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';
import { SapGatewaySessionManager } from '../helpers/SapGatewaySession';

const HOST = 'https://sap.example.test';
const A = '/sap/opu/odata/sap/ZA_SRV';

/** Static data of one workflow: shared across executions like in n8n */
const store = () => ({}) as Record<string, any>;

describe('session identity', () => {
	it('separates sessions of two OAuth2 clients on one service', async () => {
		const session = (clientId: string) => {
			const data = store();
			return {
				getCredentials: vi.fn().mockResolvedValue({
					host: HOST,
					clientId,
					accessTokenUrl: 'https://idp.example.test/token',
				}),
				getNodeParameter: () => 'sapODataOAuth2Api',
				getWorkflowStaticData: (scope: string) => (data[scope] ??= {}),
			} as unknown as IExecuteFunctions;
		};
		const shared = store();
		const withStore = (ctx: IExecuteFunctions) =>
			Object.assign(ctx, { getWorkflowStaticData: (scope: string) => (shared[scope] ??= {}) });
		const one = withStore(session('client-1'));
		const two = withStore(session('client-2'));
		SapGatewaySessionManager.updateCookies(one, HOST, A, ['SAP_SESSIONID=one; path=/']);
		expect(SapGatewaySessionManager.getCookieHeader(one, HOST, A)).toContain('one');
		expect(SapGatewaySessionManager.getCookieHeader(two, HOST, A)).toBeNull();
	});
});

describe('metadata cache identity', () => {
	const doc = (set: string) =>
		`<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx"><edmx:DataServices><Schema Namespace="Demo" xmlns="http://docs.oasis-open.org/odata/ns/edm"><EntityType Name="Row"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32"/></EntityType><EntityContainer Name="C"><EntitySet Name="${set}" EntityType="Demo.Row"/></EntityContainer></Schema></edmx:DataServices></edmx:Edmx>`;
	const connection = (id: string, options: Record<string, unknown> = {}): IExecuteFunctions =>
		({
			getNodeParameter: (name: string, _i: number, fallback: unknown) =>
				name === 'authentication'
					? 'sapODataOAuth2Api'
					: name === 'advancedOptions'
						? options
						: name === 'servicePath'
							? '/odata/test/'
							: fallback,
			getCredentials: vi.fn().mockResolvedValue({
				host: HOST,
				clientId: 'shared-client',
				accessTokenUrl: 'https://idp.example.test/token',
			}),
			getNode: () => ({ credentials: { sapODataOAuth2Api: { id, name: id } } }),
		}) as unknown as IExecuteFunctions;
	const sets = async (ctx: IExecuteFunctions, set: string) => {
		const fetch = vi.fn(async () => doc(set));
		const { lists } = await MetadataSchemaCache.document(ctx, fetch);
		return { entitySets: lists.entitySets, fetched: fetch.mock.calls.length };
	};
	beforeEach(() => MetadataSchemaCache.clear());

	it('serves one connection from the cache and separates another credential with the same OAuth2 client', async () => {
		expect(await sets(connection('cred-1'), 'First')).toEqual({
			entitySets: ['First'],
			fetched: 1,
		});
		expect(await sets(connection('cred-1'), 'Other')).toEqual({
			entitySets: ['First'],
			fetched: 0,
		});
		expect(await sets(connection('cred-2'), 'Second')).toEqual({
			entitySets: ['Second'],
			fetched: 1,
		});
	});

	it('separates connections by custom headers, whatever their form', async () => {
		const first = connection('cred-1', { customHeaders: { 'X-Tenant': 'a' } });
		const same = connection('cred-1', { customHeaders: '{"x-tenant":"a"}' });
		const other = connection('cred-1', { customHeaders: { 'X-Tenant': 'b' } });
		expect(await sets(first, 'A')).toEqual({ entitySets: ['A'], fetched: 1 });
		expect(await sets(same, 'A2')).toEqual({ entitySets: ['A'], fetched: 0 });
		expect(await sets(other, 'B')).toEqual({ entitySets: ['B'], fetched: 1 });
	});

	it('passes the item index to the fetch', async () => {
		const fetch = vi.fn(async () => doc('Rows'));
		await MetadataSchemaCache.document(connection('cred-1'), fetch, 3);
		expect(fetch).toHaveBeenCalledWith(expect.anything(), '/odata/test', 3);
	});
});
