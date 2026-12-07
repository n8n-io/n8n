import type { IDataObject, IExecuteFunctions, IHttpRequestOptions } from 'n8n-workflow';
import { sapMessagesFromHeader } from '../helpers/HttpStatus';
import { SapOData } from '../SapOData.node';
import { sapODataProperties } from '../resources';
import { MetadataSchemaCache } from '../helpers/MetadataSchema';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

// SAP Gateway answers a successful write with the sap-message header
// (SAP-39: PATCH 204, CMD_API/007 warning with details). The messages go on
// the success item as `sapMessages`, in the shape of the error item list.
const HEADER = {
	code: 'CMD_API/007',
	message: 'Customer 1000640 is from an EU country/region; enter a VAT registration number',
	longtext_url: '/sap/opu/odata/iwbep/message_text;o=LOCAL/?msg_id=CMD_API&msg_no=007',
	target: '',
	severity: 'warning',
	transition: false,
	details: [
		{
			code: 'CVI_API/007',
			message: 'Check the VAT registration number',
			severity: 'warning',
			target: 'VATRegistration',
		},
		{
			code: 'API_BP_MSG/038',
			message: 'Business partner 1000640 changed',
			severity: 'info',
			target: '',
		},
		{
			code: 'CMD_API/007',
			message: 'Customer 1000640 is from an EU country/region; enter a VAT registration number',
			severity: 'warning',
			target: '',
		},
	],
};
// An empty target (SAP sends "" for none) is reported as null
const EXPECTED = [
	{
		code: 'CMD_API/007',
		message: 'Customer 1000640 is from an EU country/region; enter a VAT registration number',
		severity: 'warning',
		target: null,
	},
	{
		code: 'CVI_API/007',
		message: 'Check the VAT registration number',
		severity: 'warning',
		target: 'VATRegistration',
	},
	{
		code: 'API_BP_MSG/038',
		message: 'Business partner 1000640 changed',
		severity: 'info',
		target: null,
	},
];

describe('sapMessagesFromHeader', () => {
	it('reads raw JSON, main message first, details without the repeated main message', () => {
		expect(sapMessagesFromHeader({ 'sap-message': JSON.stringify(HEADER) })).toEqual(EXPECTED);
	});

	it('reads a URL-encoded header and any header casing, also as an array', () => {
		expect(
			sapMessagesFromHeader({ 'SAP-Message': encodeURIComponent(JSON.stringify(HEADER)) }),
		).toEqual(EXPECTED);
		expect(sapMessagesFromHeader({ 'sap-message': [JSON.stringify(HEADER)] })).toEqual(EXPECTED);
	});

	it('keeps a percent sign in raw JSON text and leaves a missing severity null', () => {
		const raw = JSON.stringify({ code: 'Z/001', message: 'Discount 100% applied' });
		expect(sapMessagesFromHeader({ 'sap-message': raw })).toEqual([
			{ code: 'Z/001', message: 'Discount 100% applied', severity: null, target: null },
		]);
	});

	it('returns nothing without the header, for empty, invalid or message-less content, and caps the list', () => {
		expect(sapMessagesFromHeader(undefined)).toBeUndefined();
		expect(sapMessagesFromHeader({ 'content-type': 'application/json' })).toBeUndefined();
		expect(sapMessagesFromHeader({ 'sap-message': '' })).toBeUndefined();
		expect(sapMessagesFromHeader({ 'sap-message': 'not json %ZZ' })).toBeUndefined();
		expect(sapMessagesFromHeader({ 'sap-message': JSON.stringify({ code: 'X' }) })).toBeUndefined();
		const many = {
			message: 'main',
			details: Array.from({ length: 80 }, (_, i) => ({ code: `C${i}`, message: `m${i}` })),
		};
		expect(sapMessagesFromHeader({ 'sap-message': JSON.stringify(many) })).toHaveLength(50);
	});

	it('masks credential-looking text in messages', () => {
		const raw = JSON.stringify({ code: 'Z/002', message: 'password: hunter2secret' });
		expect(sapMessagesFromHeader({ 'sap-message': raw })![0].message).not.toContain(
			'hunter2secret',
		);
	});
});

interface Reply {
	status: number;
	headers?: Record<string, string>;
	body?: unknown;
}
function contextFor(params: Record<string, unknown>, replies: Reply[], version = 'v2') {
	const data: Record<string, IDataObject> = {};
	const requests: IHttpRequestOptions[] = [];
	const transport = async (o: IHttpRequestOptions): Promise<unknown> => {
		const headers = Object.fromEntries(
			Object.entries(o.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]),
		);
		if (o.method === 'GET' && headers['x-csrf-token'] === 'Fetch')
			return { statusCode: 200, headers: { 'x-csrf-token': 'TOKEN' }, body: {} };
		// A $metadata request takes a reply only when the next one is a
		// document; otherwise the service has none
		const isMetadata = String(o.url).includes('$metadata');
		const hasDocument = typeof replies[0]?.body === 'string' && replies[0].body.startsWith('<');
		if (isMetadata && !hasDocument) {
			throw Object.assign(new Error('Request failed with status code 404'), {
				httpCode: '404',
				cause: { response: { status: 404, headers: {}, data: '' } },
			});
		}
		requests.push(o);
		const reply = replies.shift() ?? { status: 204, headers: {}, body: '' };
		if (reply.status >= 400) {
			throw Object.assign(new Error(`Request failed with status code ${reply.status}`), {
				httpCode: String(reply.status),
				cause: {
					response: { status: reply.status, headers: reply.headers ?? {}, data: reply.body },
				},
			});
		}
		return o.returnFullResponse
			? { statusCode: reply.status, headers: reply.headers ?? {}, body: reply.body }
			: reply.body;
	};
	const all: Record<string, unknown> = {
		resource: 'entity',
		servicePath: '/sap/opu/odata/sap/API_BUSINESS_PARTNER/',
		entitySet: 'A_BusinessPartner',
		authentication: 'sapODataApi',
		advancedOptions: { odataVersion: version, convertDataTypes: false },
		...params,
	};
	const ctx = {
		getInputData: () => [{ json: {} }],
		getNode: () => ({
			id: 'write-messages',
			name: 'SAP OData',
			type: 'sapOData',
			typeVersion: 1,
			position: [0, 0],
			parameters: all,
		}),
		getNodeParameter: (name: string, _i: number, fallback: unknown) =>
			name in all
				? all[name]
				: (sapODataProperties.find((p) => p.name === name)?.default ?? fallback),
		getCredentials: vi.fn().mockResolvedValue({
			host: 'https://sap.example.test',
			authentication: 'basicAuth',
			username: 'u',
			password: 'p',
		}),
		getWorkflowStaticData: (scope: string) => (data[scope] ??= {}),
		continueOnFail: () => false,
		helpers: {
			httpRequestWithAuthentication: async (_t: string, o: IHttpRequestOptions) =>
				await transport(o),
		},
		logger: { warn: vi.fn(), debug: vi.fn() },
	} as unknown as IExecuteFunctions;
	return { ctx, requests };
}
const withHeader = { 'sap-message': JSON.stringify(HEADER) };

describe('messages on success items of writes', () => {
	beforeEach(() => {
		MetadataSchemaCache.clear();
	});

	it('update answered 204 with the header gives { success: true, sapMessages }', async () => {
		const { ctx } = contextFor(
			{ operation: 'update', entityKey: "'1000640'", data: { SearchTerm1: 'TBCUST' } },
			[{ status: 204, headers: withHeader, body: '' }],
		);
		const [items] = await new SapOData().execute.call(ctx);
		expect(items.map((i) => i.json)).toEqual([{ success: true, sapMessages: EXPECTED }]);
	});

	it('create with a body and the header keeps the entity and adds messages after conversion', async () => {
		const { ctx } = contextFor({ operation: 'create', data: { BusinessPartnerCategory: '2' } }, [
			{
				status: 201,
				headers: withHeader,
				body: { d: { BusinessPartner: '1000641', __metadata: { uri: 'x' } } },
			},
		]);
		const [items] = await new SapOData().execute.call(ctx);
		expect(items[0].json).toEqual({ BusinessPartner: '1000641', sapMessages: EXPECTED });
	});

	it('delete with the header reports success with messages; without the header no sapMessages field', async () => {
		const withMessages = contextFor({ operation: 'delete', entityKey: "'1000640'" }, [
			{ status: 204, headers: withHeader, body: '' },
		]);
		expect((await new SapOData().execute.call(withMessages.ctx))[0].map((i) => i.json)).toEqual([
			{ success: true, sapMessages: EXPECTED },
		]);
		const silent = contextFor({ operation: 'delete', entityKey: "'1000640'" }, [
			{ status: 204, headers: {}, body: '' },
		]);
		expect((await new SapOData().execute.call(silent.ctx))[0].map((i) => i.json)).toEqual([
			{ success: true },
		]);
	});

	it('takes the header of the final response after a CSRF renewal', async () => {
		const { ctx, requests } = contextFor(
			{ operation: 'update', entityKey: "'1000640'", data: { SearchTerm1: 'X' } },
			[
				{
					status: 403,
					headers: { 'x-csrf-token': 'Required' },
					body: { error: { code: 'CSRF', message: 'CSRF token validation failed' } },
				},
				{ status: 204, headers: withHeader, body: '' },
			],
		);
		const [items] = await new SapOData().execute.call(ctx);
		expect(items[0].json).toEqual({ success: true, sapMessages: EXPECTED });
		expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(2);
	});

	it('keeps an entity property named messages and leaves reads untouched', async () => {
		const create = contextFor({ operation: 'create', data: {} }, [
			{ status: 201, headers: withHeader, body: { d: { ID: '1', messages: 'own' } } },
		]);
		expect((await new SapOData().execute.call(create.ctx))[0][0].json).toEqual({
			ID: '1',
			messages: 'own',
			sapMessages: EXPECTED,
		});
		const read = contextFor({ operation: 'get', entityKey: "'1'" }, [
			{ status: 200, headers: withHeader, body: { d: { ID: '1' } } },
		]);
		expect((await new SapOData().execute.call(read.ctx))[0][0].json).toEqual({ ID: '1' });
	});

	it('attaches messages to a V4 action import answered 204', async () => {
		const { ctx } = contextFor(
			{
				resource: 'functionImport',
				operation: 'functionImport',
				functionName: 'Action::Release',
				functionParameters: {},
				servicePath: '/odata/v4/srv/',
			},
			[
				{
					status: 200,
					headers: {},
					body: '<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" Version="4.0"><edmx:DataServices><Schema xmlns="http://docs.oasis-open.org/odata/ns/edm" Namespace="S"><Action Name="Release"/><EntityContainer Name="C"><ActionImport Name="Release" Action="S.Release"/></EntityContainer></Schema></edmx:DataServices></edmx:Edmx>',
				},
				{
					status: 204,
					// V4 sends sap-messages, plural, a JSON array with numericSeverity
					headers: {
						'sap-messages': JSON.stringify([
							{ code: '', message: 'Order released', numericSeverity: 2, target: '' },
						]),
					},
					body: '',
				},
			],
			'v4',
		);
		const [items] = await new SapOData().execute.call(ctx);
		expect(items[0].json).toEqual({
			success: true,
			sapMessages: [{ code: '', message: 'Order released', severity: 'info', target: null }],
		});
	});
});
