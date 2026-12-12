import type { ILoadOptionsFunctions } from 'n8n-workflow';
import { sapODataListSearch } from '../methods/listSearch';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

// The Function Import and the bound operation pickers fail with a message
// when they have nothing to list. A [Warning] row with an empty value could
// be selected and would save an empty value.
const HOST = 'https://sap.example.test';
const SERVICE = { mode: 'list', value: '/odata/v4/shop/' };

const METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
<edmx:DataServices>
<Schema Namespace="Shop" xmlns="http://docs.oasis-open.org/odata/ns/edm">
<EntityType Name="Order"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32" Nullable="false"/></EntityType>
<Function Name="CountOpen"><ReturnType Type="Edm.Int32"/></Function>
<Action Name="Close" IsBound="true"><Parameter Name="in" Type="Shop.Order"/></Action>
<EntityContainer Name="C">
<EntitySet Name="Orders" EntityType="Shop.Order"/>
<FunctionImport Name="CountOpen" Function="Shop.CountOpen"/>
</EntityContainer>
</Schema>
</edmx:DataServices>
</edmx:Edmx>`;

/** Editor context; the answer is the $metadata document, an HTTP status or a thrown error */
function editor(current: Record<string, unknown>, answer: string | number | Error = METADATA) {
	const all: Record<string, unknown> = {
		servicePath: SERVICE,
		entitySet: { mode: 'list', value: 'Orders' },
		operation: 'callEntityOperation',
		...current,
	};
	return {
		getCurrentNodeParameter: (name: string) => all[name],
		getNodeParameter: (_name: string, _index: number, fallback: unknown) => fallback,
		getCredentials: vi.fn().mockResolvedValue({
			host: HOST,
			authentication: 'basicAuth',
			username: 'u',
			password: 'p',
		}),
		getNode: () => ({
			id: 'pickers',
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

const failure = async (search: Promise<unknown>) =>
	(await search.catch((error: Error) => error)) as Error;

const functionImports = async (ctx: ILoadOptionsFunctions) =>
	(await sapODataListSearch.functionImportSearch.call(ctx)).results;
const boundOperations = async (ctx: ILoadOptionsFunctions) =>
	(await sapODataListSearch.boundOperationSearch.call(ctx)).results;

beforeEach(() => MetadataSchemaCache.clear());

describe('"From List" search of the function import', () => {
	it('lists the function imports of the selected service', async () => {
		expect((await functionImports(editor({}))).map((result) => result.value)).toEqual([
			'Function::CountOpen',
		]);
	});

	it.each([undefined, '', { mode: 'list', value: '' }, '/sap/opu/odata/sap/'])(
		'fails without a selected service (%j) instead of offering a selectable row',
		async (servicePath) => {
			expect((await failure(functionImports(editor({ servicePath })))).message).toBe(
				'No service selected. Select a service first, or enter its path in "By Path" mode.',
			);
		},
	);

	it('fails with the missing SAP authorizations when SAP answers 403', async () => {
		expect((await failure(functionImports(editor({}, 403)))).message).toBe(
			'Access forbidden: missing SAP authorizations for this service',
		);
	});

	it('fails with the sanitized reason for any other error', async () => {
		const error = await failure(
			functionImports(editor({}, new Error('Service broken, password=leak-me'))),
		);
		expect(error.message).toMatch(/^The function imports could not be read: /);
		expect(error.message).not.toContain('leak-me');
	});
});

describe('"From List" search of the bound operation', () => {
	it('lists the bound operations of the selected entity set', async () => {
		expect((await boundOperations(editor({}))).map((result) => result.value)).toEqual([
			'Action::Shop.Close',
		]);
	});

	it('fails for an entity set given as a URL', async () => {
		const ctx = editor({ entitySet: { mode: 'url', value: `${HOST}/odata/v4/shop/Orders(1)` } });
		expect((await failure(boundOperations(ctx))).message).toBe(
			'Select a service and an entity set first, or enter the action or function by name',
		);
	});

	it('fails with the missing SAP authorizations when SAP answers 403', async () => {
		expect((await failure(boundOperations(editor({}, 403)))).message).toBe(
			'Access forbidden: missing SAP authorizations for this service',
		);
	});

	it('fails with the sanitized reason for any other error', async () => {
		const error = await failure(
			boundOperations(editor({}, new Error('Service broken, password=leak-me'))),
		);
		expect(error.message).toMatch(/^The bound actions and functions could not be read: /);
		expect(error.message).not.toContain('leak-me');
	});
});
