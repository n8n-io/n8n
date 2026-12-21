import type { Mock } from 'vitest';
import type { IExecuteFunctions } from 'n8n-workflow';
import { parseMetadataForCallables } from '../helpers/QueryBuilder';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';
import { SapOData } from '../SapOData.node';
import { sapODataProperties } from '../resources';
import { sapODataApiRequest } from '../transport/SapRequest';

vi.mock('../transport/SapRequest', async () => ({
	...(await vi.importActual<Record<string, unknown>>('../transport/SapRequest')),
	sapODataApiRequest: vi.fn(),
}));

const request = sapODataApiRequest as Mock;
const v4 = `<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" Version="4.0">
<Schema Namespace="Example.Model" Alias="M" xmlns="http://docs.oasis-open.org/odata/ns/edm">
  <Function Name="Count"><Parameter Name="country" Type="Edm.String"/></Function>
  <Function Name="Lookup"><Parameter Name="id" Type="Edm.Guid"/></Function>
  <Function Name="Hidden"/>
  <Function Name="Bound" IsBound="true"/>
  <Action Name="Release"/>
  <EntityContainer Name="Container">
    <FunctionImport Name="GetCustomerCount" Function="M.Count"/>
    <FunctionImport Name="FindProduct" Function="Example.Model.Lookup"/>
    <ActionImport Name="ReleaseOrder" Action="M.Release"/>
  </EntityContainer>
</Schema></edmx:Edmx>`;
const v2 = `<Schema Namespace="Example"><EntityContainer>
  <FunctionImport Name="GetCustomerCount" m:HttpMethod="GET">
    <Parameter Name="country" Type="Edm.String" Mode="In"/>
    <Parameter Name="since" Type="Edm.DateTime" Mode="In"/>
  </FunctionImport>
  <FunctionImport Name="ReleaseOrder" m:HttpMethod="POST"/>
</EntityContainer></Schema>`;
const country = { name: 'country', type: 'Edm.String', nullable: true, optional: false };
const since = { name: 'since', type: 'Edm.DateTime', nullable: true, optional: false };

/** As n8n does: extractValue unwraps a resource locator { mode, value } */
const asExtracted = (value: unknown, options?: { extractValue?: boolean }) =>
	options?.extractValue && typeof value === 'object' && value !== null && 'value' in value
		? (value as { value: unknown }).value
		: value;

function execution(
	version: string,
	values: Record<string, unknown>,
	itemCount = 1,
): IExecuteFunctions {
	const params: Record<string, unknown> = {
		resource: 'functionImport',
		operation: 'functionImport',
		functionName: { mode: 'list', value: 'Function::GetCustomerCount' },
		functionParameters: '{"country":"DE"}',
		servicePath: '/service',
		advancedOptions: { odataVersion: version },
		...values,
	};
	return {
		getInputData: () => Array.from({ length: itemCount }, () => ({ json: {} })),
		getNode: () => ({ id: 'callable', name: 'SAP OData', type: 'sapOData', parameters: params }),
		getCredentials: vi.fn().mockResolvedValue({ host: 'https://sap.example.com' }),
		getNodeParameter: (
			name: string,
			_i: number,
			fallback: unknown,
			options?: { extractValue?: boolean },
		) =>
			asExtracted(
				name in params
					? params[name]
					: (sapODataProperties.find((p) => p.name === name)?.default ?? fallback),
				options,
			),
		continueOnFail: () => false,
	} as unknown as IExecuteFunctions;
}

describe('callable discovery', () => {
	it('lists V4 imports under their public names and correct types, not definition names', () => {
		expect(parseMetadataForCallables(v4)).toEqual([
			{
				name: 'FindProduct',
				type: 'Function',
				parameters: [{ name: 'id', type: 'Edm.Guid', nullable: true, optional: false }],
			},
			{ name: 'GetCustomerCount', type: 'Function', parameters: [country] },
			{ name: 'ReleaseOrder', type: 'Action' },
		]);
	});
	it('recognizes XML prefixes, single quotes and reordered attributes', () => {
		const xml = v4
			.replace(
				/<(\/?)(Schema|FunctionImport|Function|ActionImport|Action|EntityContainer)(\s|>)/g,
				'<$1edm:$2$3',
			)
			.replace(
				'Name="FindProduct" Function="Example.Model.Lookup"',
				"Function='Example.Model.Lookup' Name='FindProduct'",
			);
		expect(parseMetadataForCallables(xml)).toEqual(parseMetadataForCallables(v4));
		expect(parseMetadataForCallables(xml)).toContainEqual({
			name: 'FindProduct',
			type: 'Function',
			parameters: [{ name: 'id', type: 'Edm.Guid', nullable: true, optional: false }],
		});
	});
	it('does not expose bound or unimported definitions as root operations', () => {
		expect(
			parseMetadataForCallables(v4.replace(/<EntityContainer[\s\S]*<\/EntityContainer>/, '')),
		).toEqual([]);
	});
	it('ignores comments and imports of bound-only definitions', () => {
		const xml = v4.replace(
			'<EntityContainer Name="Container">',
			'<EntityContainer Name="Container"><FunctionImport Name="Bad" Function="M.Bound"/><!-- <FunctionImport Name="Fake"/> -->',
		);
		expect(parseMetadataForCallables(xml).map((c) => c.name)).toEqual([
			'FindProduct',
			'GetCustomerCount',
			'ReleaseOrder',
		]);
	});
	it('retains declared V2 HTTP methods', () => {
		expect(parseMetadataForCallables(v2)).toEqual([
			{
				name: 'GetCustomerCount',
				type: 'FunctionImport',
				httpMethod: 'GET',
				parameters: [country, since],
			},
			{ name: 'ReleaseOrder', type: 'FunctionImport', httpMethod: 'POST' },
		]);
	});
	it('resolves cross-schema imports and unbound overloads declared after the container', () => {
		const xml = `<Schema Namespace="Public"><EntityContainer Name="C">
			<FunctionImport Name="Find" Function="D.Lookup"/></EntityContainer></Schema>
			<Schema Namespace="Definitions" Alias="D"><Function Name="Lookup" IsBound="true"/>
			<Function Name="Lookup" IsBound="false"/><Function Name="Lookup"/></Schema>`;
		expect(parseMetadataForCallables(xml)).toEqual([{ name: 'Find', type: 'Function' }]);
	});
	it('does not invent a callable for an unresolved reference', () => {
		expect(
			parseMetadataForCallables('<FunctionImport Name="Missing" Function="Other.Missing"/>'),
		).toEqual([]);
	});
});

describe('callable execution through the node', () => {
	beforeEach(() => {
		request.mockReset();
		MetadataSchemaCache.clear();
	});
	async function run(version: string, values: Record<string, unknown> = {}, metadata?: string) {
		request.mockImplementation(async (_method: string, resource: string) =>
			resource === '/$metadata' ? (metadata ?? (version === 'v2' ? v2 : v4)) : { value: 3 },
		);
		const result = await new SapOData().execute.call(execution(version, values));
		return {
			result,
			calls: request.mock.calls.filter((c) => c[1] !== '/$metadata').map((c) => c.slice(0, 3)),
		};
	}
	// Options are the sixth argument of sapODataApiRequest (after method,
	// resource, body, qs, uri); the metadata GET is filtered out
	const optionsOf = () => request.mock.calls.filter((c) => c[1] !== '/$metadata').map((c) => c[5]);
	const ETAG = 'W/"\'20240115103000\'"';

	describe('ETag option on function imports', () => {
		it('sends If-Match with a V2 import declared POST, together with the body-less switch', async () => {
			const { calls } = await run('v2', {
				functionName: 'FunctionImport::ReleaseOrder',
				advancedOptions: { odataVersion: 'v2', etag: ETAG },
			});
			expect(calls).toEqual([['POST', "/ReleaseOrder?country='DE'", {}]]);
			expect(optionsOf()).toEqual([{ emptyBody: 'omit', headers: { 'If-Match': ETAG } }]);
		});
		it('sends If-Match with a V4 action import, without the body-less switch', async () => {
			const { calls } = await run('v4', {
				functionName: 'Action::ReleaseOrder',
				advancedOptions: { odataVersion: 'v4', etag: ETAG },
			});
			expect(calls).toEqual([['POST', '/ReleaseOrder', { country: 'DE' }]]);
			expect(optionsOf()).toEqual([{ headers: { 'If-Match': ETAG } }]);
		});
		it.each([
			['V2 import declared GET', 'v2', { functionName: 'FunctionImport::GetCustomerCount' }],
			['V4 function', 'v4', {}],
		])('ignores the ETag on GET (%s)', async (_label, version, values) => {
			const { calls } = await run(version, {
				...values,
				advancedOptions: { odataVersion: version, etag: ETAG },
			});
			expect(calls[0][0]).toBe('GET');
			expect(optionsOf()).toEqual([{}]);
		});
		it('sends no If-Match when the field is empty or missing', async () => {
			await run('v2', {
				functionName: 'FunctionImport::ReleaseOrder',
				advancedOptions: { odataVersion: 'v2', etag: '' },
			});
			expect(optionsOf()).toEqual([{ emptyBody: 'omit' }]);
			request.mockReset();
			await run('v2', { functionName: 'FunctionImport::ReleaseOrder' });
			expect(optionsOf()).toEqual([{ emptyBody: 'omit' }]);
		});
		it.each(['W/"1"\r\nX-Injected: 1', 'W/"ä"', 'tab\there'])(
			'rejects %j before any request',
			async (bad) => {
				await expect(
					run('v2', {
						functionName: 'FunctionImport::ReleaseOrder',
						advancedOptions: { odataVersion: 'v2', etag: bad },
					}),
				).rejects.toThrow('ETag contains characters that are not allowed in a header');
				expect(request.mock.calls.filter((c) => c[1] !== '/$metadata')).toHaveLength(0);
			},
		);
	});

	it('invokes a V4 function with GET and its parameters in parentheses', async () => {
		const { calls, result } = await run('v4');
		expect(calls).toEqual([['GET', "/GetCustomerCount(country='DE')", {}]]);
		expect(result[0][0].json).toEqual({ value: 3 });
	});
	it('uses POST and the JSON body for a V4 action', async () => {
		const { calls } = await run('v4', { functionName: 'Action::ReleaseOrder' });
		expect(calls).toEqual([['POST', '/ReleaseOrder', { country: 'DE' }]]);
	});
	it.each([
		['v4', { value: [{ ID: 1 }, { ID: 2 }] }],
		['v2', { d: { results: [{ ID: 1 }, { ID: 2 }] } }],
	])('returns one item per entry of a %s collection result', async (version, response) => {
		request.mockImplementation(async (_method: string, resource: string) =>
			resource === '/$metadata' ? (version === 'v2' ? v2 : v4) : response,
		);
		const [items] = await new SapOData().execute.call(
			execution(version, {
				...(version === 'v2' ? { functionName: 'FunctionImport::GetCustomerCount' } : {}),
			}),
		);
		expect(items.map((item) => item.json)).toEqual([{ ID: 1 }, { ID: 2 }]);
		expect(items.map((item) => item.pairedItem)).toEqual([{ item: 0 }, { item: 0 }]);
	});
	it('returns no item for an empty collection result', async () => {
		request.mockImplementation(async (_method: string, resource: string) =>
			resource === '/$metadata' ? v4 : { value: [] },
		);
		const [items] = await new SapOData().execute.call(execution('v4', {}));
		expect(items).toEqual([]);
	});
	it.each(['FunctionImport::GetCustomerCount', 'GetCustomerCount'])(
		'resolves old or manual V4 selection %s from metadata',
		async (functionName) => {
			const { calls } = await run('v4', { functionName });
			expect(calls).toEqual([['GET', "/GetCustomerCount(country='DE')", {}]]);
		},
	);
	it('resolves a manually named V4 action', async () => {
		const { calls } = await run('v4', { functionName: 'ReleaseOrder' });
		expect(calls).toEqual([['POST', '/ReleaseOrder', { country: 'DE' }]]);
	});
	it('uses the declared method and query parameters for a V2 import', async () => {
		const { calls } = await run('v2', { functionName: 'FunctionImport::GetCustomerCount' });
		expect(calls).toEqual([['GET', "/GetCustomerCount?country='DE'", {}]]);
	});
	it('uses POST with query parameters for a V2 import that declares POST', async () => {
		const { calls } = await run('v2', { functionName: 'FunctionImport::ReleaseOrder' });
		expect(calls).toEqual([['POST', "/ReleaseOrder?country='DE'", {}]]);
	});
	it('reads the function import picker with extractValue', async () => {
		request.mockImplementation(async (_method: string, resource: string) =>
			resource === '/$metadata' ? v4 : { value: 3 },
		);
		const ctx = execution('v4', {});
		const read = vi.spyOn(ctx, 'getNodeParameter');
		await new SapOData().execute.call(ctx);
		expect(read).toHaveBeenCalledWith('functionName', 0, '', { extractValue: true });
	});
	it('takes method and URL form from $metadata, not from stored parameter values', async () => {
		const { calls } = await run('v4', {
			functionHttpMethod: 'POST',
			functionUrlFormat: 'querystring',
		});
		expect(calls).toEqual([['GET', "/GetCustomerCount(country='DE')", {}]]);
	});
	it('formats V4 UUIDs without the V2 prefix', async () => {
		const id = '0a71e5d7-e655-1eea-a8ad-4250e12b7e5e';
		const { calls } = await run('v4', {
			functionName: 'Function::FindProduct',
			functionParameters: JSON.stringify({ id }),
		});
		expect(calls[0][1]).toBe(`/FindProduct(id=${id})`);
	});
	it('retains V2 UUID literal syntax', async () => {
		const id = '0a71e5d7-e655-1eea-a8ad-4250e12b7e5e';
		const { calls } = await run(
			'v2',
			{ functionName: 'FindProduct', functionParameters: JSON.stringify({ id }) },
			'<Schema Namespace="X"><FunctionImport Name="FindProduct" m:HttpMethod="GET"><Parameter Name="id" Type="Edm.Guid" Mode="In"/></FunctionImport></Schema>',
		);
		expect(calls[0][1]).toBe(`/FindProduct?id=guid'${id}'`);
	});
	it.each([
		['A&B', 'A%26B'],
		['A#B', 'A%23B'],
		['A+B', 'A%2BB'],
		['A?B', 'A%3FB'],
		['A%26B', 'A%2526B'],
		['A/B', 'A%2FB'],
		["O'Neil", "O''Neil"],
		['Köln', 'K%C3%B6ln'],
	])('percent-encodes the content of the string parameter %s', async (value, encoded) => {
		const { calls } = await run('v4', { functionParameters: JSON.stringify({ country: value }) });
		expect(calls[0][1]).toBe(`/GetCustomerCount(country='${encoded}')`);
	});
	it('percent-encodes string parameters in the V2 query form', async () => {
		const { calls } = await run('v2', {
			functionName: 'FunctionImport::GetCustomerCount',
			functionParameters: '{"country":"A&B"}',
		});
		expect(calls[0][1]).toBe("/GetCustomerCount?country='A%26B'");
	});
	it('encodes the plus sign of a V2 date-time offset and keeps its colons', async () => {
		const { calls } = await run('v2', {
			functionName: 'FunctionImport::GetCustomerCount',
			functionParameters: '{"at":"2026-12-31T10:00:00+01:00"}',
		});
		expect(calls[0][1]).toBe("/GetCustomerCount?at=datetimeoffset'2026-12-31T10:00:00%2B01:00'");
	});
	it.each(['a&b=1', 'a b', '1abc', ''])(
		'rejects the parameter name %j before the request',
		async (name) => {
			await expect(
				run('v4', { functionParameters: JSON.stringify({ [name]: 'x' }) }),
			).rejects.toThrow('Invalid parameter name');
			expect(request.mock.calls.map((c) => c[1])).not.toContain(
				expect.stringContaining('GetCustomerCount'),
			);
		},
	);
	it('adds empty parentheses to a parameterless V4 function', async () => {
		const { calls } = await run('v4', { functionParameters: '{}' });
		expect(calls[0][1]).toBe('/GetCustomerCount()');
	});
	it('uses the declared V4 type for a value that looks like a date', async () => {
		const { calls } = await run('v4', { functionParameters: '{"country":"2026-10-31"}' });
		expect(calls[0][1]).toBe("/GetCustomerCount(country='2026-10-31')");
	});
	it('uses the declared V2 types with their literal prefixes', async () => {
		const { calls } = await run('v2', {
			functionName: 'FunctionImport::GetCustomerCount',
			functionParameters: '{"country":"2026-10-31","since":"2026-12-31T10:00:00"}',
		});
		expect(calls[0][1]).toBe(
			"/GetCustomerCount?country='2026-10-31'&since=datetime'2026-12-31T10:00:00'",
		);
	});
	it.each(['09:15:00', 'PT09H15M00S'])(
		'sends the V2 Edm.Time value %s as a duration',
		async (at) => {
			const metadata = v2.replace(
				'<Parameter Name="since" Type="Edm.DateTime" Mode="In"/>',
				'<Parameter Name="since" Type="Edm.DateTime" Mode="In"/><Parameter Name="at" Type="Edm.Time" Mode="In"/>',
			);
			const { calls } = await run(
				'v2',
				{
					functionName: 'FunctionImport::GetCustomerCount',
					functionParameters: JSON.stringify({ country: 'DE', at }),
				},
				metadata,
			);
			expect(calls[0][1]).toBe("/GetCustomerCount?country='DE'&at=time'PT09H15M00S'");
		},
	);
	it('formats an undeclared parameter by the shape of its value', async () => {
		const { calls } = await run('v2', {
			functionName: 'FunctionImport::GetCustomerCount',
			functionParameters: '{"extra":"2026-10-31"}',
		});
		expect(calls[0][1]).toBe('/GetCustomerCount?extra=2026-10-31');
	});
	it('rejects a value that does not fit the declared V4 type before the request', async () => {
		await expect(
			run('v4', { functionName: 'Function::FindProduct', functionParameters: '{"id":"x"}' }),
		).rejects.toThrow('Invalid value for parameter id (Edm.Guid)');
	});
	it.each(['Function::GetCustomerCount', 'Action::ReleaseOrder', 'FunctionImport::Legacy'])(
		'sends no request for %s when $metadata cannot be read',
		async (functionName) => {
			request.mockImplementation(async (_method: string, resource: string) => {
				if (resource === '/$metadata') throw new Error('Forbidden');
				return { value: 3 };
			});
			await expect(new SapOData().execute.call(execution('v4', { functionName }))).rejects.toThrow(
				/The service \$metadata could not be read/,
			);
			expect(request.mock.calls.map((c) => c.slice(0, 2))).toEqual([['GET', '/$metadata']]);
		},
	);
	it('reads $metadata once for several items', async () => {
		request.mockImplementation(async (_method: string, resource: string) =>
			resource === '/$metadata' ? v2 : { d: { GetCustomerCount: 3 } },
		);
		const [items] = await new SapOData().execute.call(
			execution('v2', { functionName: 'FunctionImport::GetCustomerCount' }, 3),
		);
		expect(items).toHaveLength(3);
		expect(request.mock.calls.filter((c) => c[1] === '/$metadata')).toHaveLength(1);
	});
	it.each([
		['a scalar as { value }, like V4', 3, { value: 3 }],
		['a complex result as the object itself, like V4', { Total: 3 }, { Total: 3 }],
	])('unwraps the V2 function name wrapper: %s', async (_case, result, expected) => {
		request.mockImplementation(async (_method: string, resource: string) =>
			resource === '/$metadata' ? v2 : { d: { GetCustomerCount: result } },
		);
		const [items] = await new SapOData().execute.call(
			execution('v2', { functionName: 'FunctionImport::GetCustomerCount' }),
		);
		expect(items.map((i) => i.json)).toEqual([expected]);
	});
	it('keeps a V2 result with more properties than the function name as it is', async () => {
		request.mockImplementation(async (_method: string, resource: string) =>
			resource === '/$metadata' ? v2 : { d: { GetCustomerCount: 3, Other: 1 } },
		);
		const [items] = await new SapOData().execute.call(
			execution('v2', { functionName: 'FunctionImport::GetCustomerCount' }),
		);
		expect(items.map((i) => i.json)).toEqual([{ GetCustomerCount: 3, Other: 1 }]);
	});
	it('uses POST when a V2 import declares no method', async () => {
		request.mockImplementation(async (_method, resource) =>
			resource === '/$metadata'
				? '<Schema Namespace="X"><FunctionImport Name="Legacy"/></Schema>'
				: { value: 3 },
		);
		await new SapOData().execute.call(execution('v2', { functionName: 'FunctionImport::Legacy' }));
		expect(request.mock.calls[1].slice(0, 3)).toEqual(['POST', "/Legacy?country='DE'", {}]);
	});
	it.each([
		['v4', 'Unknown', v4],
		['v4', 'Action::GetCustomerCount', v4],
		['v4', 'Function::ReleaseOrder', v4],
		['v2', 'FunctionImport::Unknown', v2],
	])(
		'stops before the call when %s %s is not in $metadata',
		async (version, functionName, metadata) => {
			request.mockResolvedValue(metadata);
			const name = functionName.split('::').pop();
			await expect(
				new SapOData().execute.call(execution(version, { functionName })),
			).rejects.toThrow(`Function import "${name}" was not found in $metadata`);
			expect(request.mock.calls.map((c) => c.slice(0, 2))).toEqual([['GET', '/$metadata']]);
		},
	);
});
