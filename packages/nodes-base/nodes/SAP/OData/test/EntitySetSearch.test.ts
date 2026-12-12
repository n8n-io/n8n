import type { ILoadOptionsFunctions } from 'n8n-workflow';
import { sapODataListSearch } from '../methods/listSearch';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

// The "From List" search of the entity set fails with a message when it has
// nothing to list. A [Warning] row with an empty value could be selected and
// would save an empty entity set.
const HOST = 'https://sap.example.test';
const SERVICE = { mode: 'list', value: '/odata/v4/shop/' };

const METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
<edmx:DataServices>
<Schema Namespace="Shop" xmlns="http://docs.oasis-open.org/odata/ns/edm">
<EntityType Name="Order"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32" Nullable="false"/></EntityType>
<EntityContainer Name="Container">
<EntitySet Name="Orders" EntityType="Shop.Order"/>
<EntitySet Name="OrderItems" EntityType="Shop.Order"/>
</EntityContainer>
</Schema>
</edmx:DataServices>
</edmx:Edmx>`;

/** Editor context; the answer is the $metadata document, an HTTP status or a thrown error */
function editor(servicePath: unknown, answer: string | number | Error = METADATA) {
	return {
		getCurrentNodeParameter: (name: string) => (name === 'servicePath' ? servicePath : undefined),
		getNodeParameter: (_name: string, _index: number, fallback: unknown) => fallback,
		getCredentials: vi.fn().mockResolvedValue({
			host: HOST,
			authentication: 'basicAuth',
			username: 'u',
			password: 'p',
		}),
		getNode: () => ({
			id: 'sets',
			name: 'SAP OData',
			type: 'sapOData',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		}),
		helpers: {
			httpRequestWithAuthentication: async () => {
				if (answer instanceof Error) throw answer;
				if (typeof answer === 'number') {
					throw Object.assign(new Error(`Request failed with status code ${answer}`), {
						httpCode: String(answer),
						response: { status: answer, headers: {}, data: {} },
					});
				}
				return answer;
			},
		},
		logger: { warn: vi.fn(), debug: vi.fn() },
	} as unknown as ILoadOptionsFunctions;
}

const search = async (ctx: ILoadOptionsFunctions, filter?: string) =>
	(await sapODataListSearch.entitySetSearch.call(ctx, filter)).results;

const failure = async (ctx: ILoadOptionsFunctions) =>
	(await search(ctx).catch((error: Error) => error)) as Error;

beforeEach(() => MetadataSchemaCache.clear());

describe('"From List" search of the entity set', () => {
	it('lists the entity sets of the selected service and filters them', async () => {
		const ctx = editor(SERVICE);
		expect(await search(ctx)).toEqual([
			{ name: 'OrderItems', value: 'OrderItems', url: `${HOST}/odata/v4/shop/OrderItems` },
			{ name: 'Orders', value: 'Orders', url: `${HOST}/odata/v4/shop/Orders` },
		]);
		expect((await search(ctx, 'item')).map((result) => result.value)).toEqual(['OrderItems']);
	});

	it.each([undefined, '', { mode: 'list', value: '' }, '/sap/opu/odata/sap/'])(
		'fails without a selected service (%j) instead of offering a selectable row',
		async (servicePath) => {
			expect((await failure(editor(servicePath))).message).toBe(
				'No service selected. Select a service first, or enter its path in "By Path" mode.',
			);
		},
	);

	it('fails with the missing SAP authorizations when SAP answers 403', async () => {
		const error = await failure(editor(SERVICE, 403));
		expect(error.message).toBe('Access forbidden: missing SAP authorizations for this service');
	});

	it('fails with the sanitized reason for any other error', async () => {
		const error = await failure(editor(SERVICE, new Error('Service broken, password=leak-me')));
		expect(error.message).toMatch(/^The entity sets could not be read: /);
		expect(error.message).not.toContain('leak-me');
	});
});
