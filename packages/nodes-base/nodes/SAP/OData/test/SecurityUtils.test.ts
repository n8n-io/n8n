import type { INode } from 'n8n-workflow';
import {
	buildSecureUrl,
	sanitizeErrorMessage,
	validateJsonInput,
	validateEntityKey,
	validateODataFilter,
} from '../helpers/SecurityUtils';

const node: INode = {
	name: 'SAP OData',
	type: 'n8n-nodes-sap-odata.sapOData',
	id: 'node-1',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

describe('sanitizeErrorMessage keeps SAP client numbers', () => {
	it('leaves client and mandant numbers in server texts and URLs readable', () => {
		expect(sanitizeErrorMessage('Client 999 is not valid or sap-client header is missing')).toBe(
			'Client 999 is not valid or sap-client header is missing',
		);
		expect(sanitizeErrorMessage('Mandant 100 gesperrt')).toBe('Mandant 100 gesperrt');
		expect(sanitizeErrorMessage('GET /sap/opu/odata/sap/SRV/?sap-client=100')).toContain(
			'sap-client=100',
		);
	});
	it('still masks secrets next to a client number', () => {
		const out = sanitizeErrorMessage('client=100 password: hunter2secret');
		expect(out).toContain('client=100');
		expect(out).not.toContain('hunter2secret');
	});
});

describe('sanitizeErrorMessage API key masking', () => {
	it('masks the API key in header form', () => {
		expect(sanitizeErrorMessage('Request failed: APIKey: super-secret-value')).not.toContain(
			'super-secret-value',
		);
	});

	it('masks common header spellings', () => {
		for (const header of ['APIKey', 'apikey', 'X-API-Key', 'x-api-key', 'api_key']) {
			const sanitized = sanitizeErrorMessage(`401 Unauthorized (${header}: leak-me)`);
			expect(sanitized).not.toContain('leak-me');
		}
	});

	it('still masks the query string form', () => {
		expect(sanitizeErrorMessage('GET /x?apikey=leak-me')).not.toContain('leak-me');
	});

	it('leaves unrelated text intact', () => {
		expect(sanitizeErrorMessage('Entity set A_SalesOrder not found')).toContain('A_SalesOrder');
	});
});

describe('sanitizeErrorMessage header masking', () => {
	// API key headers are a fixed list plus the header name configured on the
	// credential; other names that end in Key are data
	it('masks API key, token and secret headers', () => {
		for (const header of ['Ocp-Apim-Subscription-Key', 'X-Gateway-Token', 'client_secret']) {
			expect(sanitizeErrorMessage(`403 Forbidden (${header}: leak-me)`)).not.toContain('leak-me');
		}
	});

	it('keeps the name of an API key header', () => {
		expect(sanitizeErrorMessage('401 Ocp-Apim-Subscription-Key: leak-me')).toBe(
			'401 Ocp-Apim-Subscription-Key: [REDACTED]',
		);
		expect(sanitizeErrorMessage('Header APIKey: leak-me rejected')).toBe(
			'Header APIKey: [REDACTED] rejected',
		);
		expect(sanitizeErrorMessage('401 x-api-key: leak-me')).toBe('401 x-api-key: [REDACTED]');
	});

	it('leaves OData keys whose names end in Key readable', () => {
		for (const text of [
			"ProductSet(ProductKey='A1') not found",
			"The entity with key GuidKey='A',Item='10' does not exist in Items",
			'Resource: Orders(OrderKey=4711)',
		]) {
			expect(sanitizeErrorMessage(text)).toBe(text);
		}
	});

	it('masks the API key header name configured on the credential', () => {
		expect(sanitizeErrorMessage('403 MyGatewayKey: leak-me', 500, 'MyGatewayKey')).toBe(
			'403 MyGatewayKey: [REDACTED]',
		);
		expect(sanitizeErrorMessage('403 mygatewaykey=leak-me', 500, 'MyGatewayKey')).toBe(
			'403 mygatewaykey=[REDACTED]',
		);
		// Without the credential the name is data like any other
		expect(sanitizeErrorMessage('403 MyGatewayKey: leak-me')).toBe('403 MyGatewayKey: leak-me');
	});

	it('masks a key in query parameter form', () => {
		expect(sanitizeErrorMessage('GET /x?subscription-key=leak-me&a=1')).toBe(
			'GET /x?subscription-key=[REDACTED]&a=1',
		);
	});

	it('leaves prose with the bare word key readable', () => {
		for (const text of [
			'Invalid entity key: Contains forbidden characters (& or ?)',
			'Invalid key name in composite key: 1abc',
			'Unclosed quote in composite key value: abc',
			'Entity key: 4711 not found',
		]) {
			expect(sanitizeErrorMessage(text)).toBe(text);
		}
	});

	it('masks tokens, passwords and secrets in header and prose form', () => {
		for (const [text, secret] of [
			['403 x-csrf-token: AbC123xyz', 'AbC123xyz'],
			['Invalid token: eyJhbGciOiJSUzI1NiJ9.x.y', 'eyJhbGciOiJSUzI1NiJ9'],
			['Wrong password: Sommer2026Geheim!', 'Sommer2026Geheim'],
			['client_secret: leak-me', 'leak-me'],
			['x-gateway-token: leak-me', 'leak-me'],
		]) {
			expect(sanitizeErrorMessage(text)).not.toContain(secret);
		}
	});
});

describe('sanitizeErrorMessage shared masking', () => {
	it('masks a secret in a quoted JSON field', () => {
		const out = sanitizeErrorMessage('Request body {"password":"review-secret","ID":"1"}');
		expect(out).not.toContain('review-secret');
		expect(out).toContain('"ID":"1"');
	});

	it('masks a bare JWT and a PEM block', () => {
		expect(sanitizeErrorMessage('got eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.sig')).toBe(
			'got [REDACTED]',
		);
		expect(
			sanitizeErrorMessage('-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----'),
		).toBe('[REDACTED]');
	});

	it('drops the query of a URL, with the SAP logon parameters', () => {
		expect(
			sanitizeErrorMessage(
				'GET https://sap.example.test/sap/opu/odata/sap/SRV/?sap-user=U1&sap-password=P1 failed',
			),
		).toBe('GET https://sap.example.test/sap/opu/odata/sap/SRV/ failed');
	});

	it('leaves host names, IP addresses, paths and system IDs readable', () => {
		for (const text of [
			'connect ECONNREFUSED 10.0.0.5:8443',
			'getaddrinfo ENOTFOUND localhost:8000',
			'Log written to /usr/sap/PRD/log',
			'SID=PRD user=SAPADMIN',
		]) {
			expect(sanitizeErrorMessage(text)).toBe(text);
		}
	});

	it('marks a text that was cut', () => {
		expect(sanitizeErrorMessage('a'.repeat(600))).toBe(`${'a'.repeat(500)}... [truncated]`);
	});

	it('does not mask a placeholder twice', () => {
		expect(sanitizeErrorMessage('client_secret: leak-me')).not.toContain('[REDACTED]]');
		expect(sanitizeErrorMessage('password=[REDACTED]')).toBe('password=[REDACTED]');
	});
});

describe('sanitizeErrorMessage SAP specifics', () => {
	it('keeps the CSRF control values Required and Fetch readable', () => {
		for (const text of [
			'403 Forbidden (x-csrf-token: Required)',
			'CSRF token validation failed, x-csrf-token: required',
			'Sent x-csrf-token: Fetch',
		]) {
			expect(sanitizeErrorMessage(text)).toBe(text);
		}
	});

	it('still masks a CSRF token value and a secret next to a control value', () => {
		const out = sanitizeErrorMessage(
			'x-csrf-token: Required after x-csrf-token: AbC123xyz, password=leak-me',
		);
		expect(out).toContain('x-csrf-token: Required');
		expect(out).not.toContain('AbC123xyz');
		expect(out).not.toContain('leak-me');
	});

	it('masks a CSRF token value that only starts with a control word', () => {
		expect(sanitizeErrorMessage('x-csrf-token: RequiredAbC123')).not.toContain('AbC123');
	});

	it('masks the SAP logon cookies and keeps their names', () => {
		expect(
			sanitizeErrorMessage(
				'Cookie: SAP_SESSIONID_PRD_100=k3J9%3d; MYSAPSSO2=AjQxMDMBABhQ%3d, sap-usercontext=sap-client=100',
			),
		).toBe(
			'Cookie: SAP_SESSIONID_PRD_100=[REDACTED]; MYSAPSSO2=[REDACTED], sap-usercontext=sap-client=100',
		);
	});

	it('masks the user and password in a URL', () => {
		expect(
			sanitizeErrorMessage('GET https://user:pass@sap.example.test/sap/opu/odata/sap/SRV/ failed'),
		).toBe('GET https://[REDACTED]@sap.example.test/sap/opu/odata/sap/SRV/ failed');
	});
});

describe('filter validation', () => {
	it.each([
		"Name eq 'Acme (UK)'",
		"contains(Name,')')",
		"startswith(Name,'(')",
		"Name eq 'O''Brien (Ltd)'",
		"(Country eq 'DE' or Country eq 'AT') and contains(Name,'GmbH (')",
	])('accepts parentheses inside string literals: %s', (filter) => {
		expect(() => validateODataFilter(filter, node)).not.toThrow();
	});

	// The node encodes the filter once when it sends it, so %27 in the filter
	// is text inside the literal, not a quote that ends it
	it.each(["(Name eq 'Don%27t')", "contains(Name,'%27')"])(
		'accepts an encoded quote inside a string literal: %s',
		(filter) => {
			expect(() => validateODataFilter(filter, node)).not.toThrow();
		},
	);

	it.each([
		["(Country eq 'DE'", /unclosed parentheses/],
		["Country eq 'DE')", /more closing parentheses/],
		["contains(Name,'(')) and Price gt 5", /more closing parentheses/],
	])('rejects unbalanced parentheses outside literals: %s', (filter, description) => {
		let thrown: unknown;
		try {
			validateODataFilter(filter, node);
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toMatchObject({
			message: 'Invalid filter: Unbalanced parentheses',
			description: expect.stringMatching(description),
		});
	});
});

describe('composite entity key validation', () => {
	const GUID = '12345678-abcd-ef01-2345-6789abcdef01';

	it('accepts GUID parts in both version spellings', () => {
		expect(() => validateEntityKey(`Key1='A',Key2=guid'${GUID}'`, node)).not.toThrow();
		expect(() => validateEntityKey(`Key1='A',Key2=${GUID}`, node)).not.toThrow();
	});

	it('accepts a composite key whose first property name starts with Guid', () => {
		expect(() => validateEntityKey(`Guid=guid'${GUID}',Language='EN'`, node)).not.toThrow();
		expect(() => validateEntityKey("GuidKey='A',Item='10'", node)).not.toThrow();
	});

	it('still rejects an unquoted, non-numeric value', () => {
		expect(() => validateEntityKey("Key1='A',Key2=plain", node)).toThrow(
			/Invalid composite key value/,
		);
	});
});

describe('OData literals in entity keys', () => {
	it.each([
		"ControllingArea='0001',CostCenter='N8NT931692',ValidityEndDate=9999-12-31",
		"Key='A',ValidFrom=2026-12-31T10:00:00Z",
		"Key='A',ValidFrom=2026-12-31T10:00:00.123+01:00",
		"Key='A',ValidFrom=2026-12-31T10:00:00%2B01:00",
		"Key='A',ValidFrom=2026-12-31T10:00:00%2b01:00",
		"Key='A',Start=10:15:00",
		"Key='A',Flag=true",
		"Key='A',Flag=false",
		"Key='A',Amount=-1.5e3",
		"Key='A',Amount=+5",
		"Key='A',Id=123L",
		"Key='A',Price=1.5M",
		"Key='A',Rate=1.5e3D",
		"Key='A',Rate=2.5F",
		"Key='A',ValidTo=datetime'2026-12-31T00:00:00'",
		"Key='A',ValidTo=datetime'2026-12-31T00:00'",
		"Key='A',Changed=datetimeoffset'2026-12-31T10:00:00+01:00'",
		"Key='A',Start=time'PT09H15M00S'",
		"Key='A',Span=duration'P1DT2H'",
		"Key='A',Raw=binary'0AFF'",
		"Key='A',Raw=X'0aff'",
	])('accepts %s', (key) => {
		expect(() => validateEntityKey(key, node)).not.toThrow();
	});

	it.each([
		"datetime'2026-12-31T00:00:00'",
		"time'PT09H15M00S'",
		"datetimeoffset'2026-12-31T10:00:00Z'",
		"duration'P1D'",
	])('accepts the typed literal %s as a simple key', (key) => {
		expect(() => validateEntityKey(key, node)).not.toThrow();
	});

	it.each([
		["Key='A',ValidTo=2026-12-31&x=1", /forbidden characters/],
		["Key='A',ValidTo=2026-12-31?x", /forbidden characters/],
		["Key='A',ValidTo=2026-12-31)", /Invalid composite key value/],
		["Key='A',ValidTo=2026-12-31#x", /Invalid composite key value/],
		["Key='A',Flag=true/..", /Invalid composite key value/],
		["Key='A',Flag=tru", /Invalid composite key value/],
		["Key='A',Amount=1 2", /Invalid composite key value/],
		["Key='A',Amount=1.2L", /Invalid composite key value/],
		["Key='A',Amount=1e3M", /Invalid composite key value/],
		["Key='A',ValidTo=2026-13-01", /Invalid composite key value/],
		["Key='A',ValidTo=2026-12-32", /Invalid composite key value/],
		["Key='A',ValidTo=12026-12-31", /Invalid composite key value/],
		["Key='A',Start=24:00:00", /Invalid composite key value/],
		["Key='A',Start=10:60", /Invalid composite key value/],
		["Key='A',ValidFrom=2026-12-31T10:00:00", /Invalid composite key value/],
		["Key='A',ValidFrom=2026-12-31T10:00:00%2F01:00", /Invalid composite key value/],
		["Key='A',ValidTo=datetime'2026-12-31'", /Invalid composite key value/],
		["Key='A',ValidTo=datetime'2026-12-31T00:00:00/x'", /Invalid composite key value/],
		["Key='A',Raw=binary'0AF'", /Invalid composite key value/],
		["Key='A',Raw=binary'0A/F'", /Invalid composite key value/],
		["Key='A',Start=time'09:15:00'", /Invalid composite key value/],
	])('rejects %s', (key, message) => {
		expect(() => validateEntityKey(key, node)).toThrow(message);
	});

	it.each(["datetime'2026-12-31'", "datetime'2026-12-31T00:00:00'&x", "time'PT1H/x'"])(
		'rejects the malformed simple key %s',
		(key) => {
			expect(() => validateEntityKey(key, node)).toThrow();
		},
	);
});

describe('buildSecureUrl joins the resource', () => {
	it.each([
		['ProductSet', 'https://sap.example.com/sap/opu/odata/SAP/TEST_SRV/ProductSet'],
		['/ProductSet', 'https://sap.example.com/sap/opu/odata/SAP/TEST_SRV/ProductSet'],
		['/$metadata', 'https://sap.example.com/sap/opu/odata/SAP/TEST_SRV/$metadata'],
		['/', 'https://sap.example.com/sap/opu/odata/SAP/TEST_SRV/'],
		['', 'https://sap.example.com/sap/opu/odata/SAP/TEST_SRV'],
	])('joins %j with a separator', (resource, expected) => {
		expect(
			buildSecureUrl('https://sap.example.com', '/sap/opu/odata/SAP/TEST_SRV', resource, node),
		).toBe(expected);
	});
});

describe('validateJsonInput', () => {
	it('rejects an array', () => {
		expect(() => validateJsonInput('[1,2]', 'Data', node)).toThrow(
			'Data must be a JSON object such as {"Name": "Value"}, not an array',
		);
	});

	it('accepts an object', () => {
		expect(validateJsonInput('{"Name":"A"}', 'Data', node)).toEqual({ Name: 'A' });
	});
});
