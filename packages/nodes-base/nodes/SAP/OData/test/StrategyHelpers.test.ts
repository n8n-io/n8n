import type { IDataObject, INode } from 'n8n-workflow';
import {
	extractResult,
	parseEntityUrl,
	validateAndFormatKey,
	validateAndParseJson,
} from '../helpers/StrategyHelpers';

const node: INode = {
	name: 'SAP OData',
	type: 'n8n-nodes-sap-odata.sapOData',
	id: 'node-1',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

const GUID = '12345678-abcd-ef01-2345-6789abcdef01';

describe('validateAndFormatKey', () => {
	describe('V2', () => {
		it('wraps bare GUIDs in guid prefix', () => {
			expect(validateAndFormatKey(GUID, node, 'v2')).toBe(`guid'${GUID}'`);
		});

		it('keeps already prefixed GUIDs', () => {
			expect(validateAndFormatKey(`guid'${GUID}'`, node, 'v2')).toBe(`guid'${GUID}'`);
		});

		it('keeps quoted strings', () => {
			expect(validateAndFormatKey("'ABC123'", node, 'v2')).toBe("'ABC123'");
		});

		it('quotes bare strings', () => {
			expect(validateAndFormatKey('ABC123', node, 'v2')).toBe("'ABC123'");
		});

		it('keeps the digits of a numeric key unquoted', () => {
			expect(validateAndFormatKey('12345', node, 'v2', { ID: 'Edm.Int32' })).toBe('12345');
		});

		it('passes composite keys through', () => {
			expect(validateAndFormatKey("Key1='A',Key2='B'", node, 'v2')).toBe("Key1='A',Key2='B'");
		});
	});

	describe('V4', () => {
		it('keeps bare GUIDs bare (no prefix, no quotes)', () => {
			expect(validateAndFormatKey(GUID, node, 'v4')).toBe(GUID);
		});

		it('strips guid prefix syntax to the bare UUID', () => {
			expect(validateAndFormatKey(`guid'${GUID}'`, node, 'v4')).toBe(GUID);
		});

		it('never produces double-formatted GUIDs', () => {
			expect(validateAndFormatKey(GUID, node, 'v4')).not.toContain("guid'");
			expect(validateAndFormatKey(`guid'${GUID}'`, node, 'v4')).not.toContain("'");
		});

		it('keeps quoted strings', () => {
			expect(validateAndFormatKey("'ABC123'", node, 'v4')).toBe("'ABC123'");
		});

		it('quotes bare strings', () => {
			expect(validateAndFormatKey('ABC123', node, 'v4')).toBe("'ABC123'");
		});

		it('keeps the digits of a numeric key unquoted', () => {
			expect(validateAndFormatKey('12345', node, 'v4', { ID: 'Edm.Int32' })).toBe('12345');
		});

		it('keeps string parts of composite keys unchanged', () => {
			expect(validateAndFormatKey("Key1='A',Key2='B'", node, 'v4')).toBe("Key1='A',Key2='B'");
		});

		it('translates GUID parts inside composite keys', () => {
			expect(validateAndFormatKey(`Key1='A',Key2=guid'${GUID}'`, node, 'v4')).toBe(
				`Key1='A',Key2=${GUID}`,
			);
			expect(validateAndFormatKey(`Key1='A',Key2=${GUID}`, node, 'v2')).toBe(
				`Key1='A',Key2=guid'${GUID}'`,
			);
		});
	});

	describe('version argument and object keys', () => {
		it('formats a standalone GUID for V2', () => {
			expect(validateAndFormatKey(GUID, node, 'v2')).toBe(`guid'${GUID}'`);
		});

		it('builds composite keys from objects with escaped quotes', () => {
			expect(validateAndFormatKey({ Name: "O'Brien", Id: 7 }, node, 'v2')).toBe(
				"Name='O''Brien',Id=7",
			);
		});

		it('throws on empty keys', () => {
			expect(() => validateAndFormatKey('', node, 'v2')).toThrow(/required/);
			expect(() => validateAndFormatKey({}, node, 'v2')).toThrow(/empty/);
		});
	});

	describe('object keys follow the JavaScript type', () => {
		it.each([
			[{ ID: '0042' }, "ID='0042'"],
			[{ BusinessPartner: '1000000' }, "BusinessPartner='1000000'"],
			[{ Material: '000000123' }, "Material='000000123'"],
			[{ Amount: '1.5' }, "Amount='1.5'"],
			[{ Flag: 'true' }, "Flag='true'"],
			[{ Id: GUID }, `Id='${GUID}'`],
			[{ ID: 42 }, 'ID=42'],
			[{ Flag: true }, 'Flag=true'],
			[{ A: '1', B: 2 }, "A='1',B=2"],
		])('sends %j as %s in both versions', (key, expected) => {
			expect(validateAndFormatKey(key, node, 'v2')).toBe(expected);
			expect(validateAndFormatKey(key, node, 'v4')).toBe(expected);
		});

		it('passes an explicitly typed GUID literal through, translated per version', () => {
			expect(validateAndFormatKey({ Id: `guid'${GUID}'` }, node, 'v2')).toBe(`Id=guid'${GUID}'`);
			expect(validateAndFormatKey({ Id: `guid'${GUID}'` }, node, 'v4')).toBe(`Id=${GUID}`);
		});

		it('passes other typed literals through unchanged', () => {
			expect(
				validateAndFormatKey({ K: 'A', ValidTo: "datetime'2026-12-31T00:00:00'" }, node, 'v2'),
			).toBe("K='A',ValidTo=datetime'2026-12-31T00:00:00'");
		});

		it('escapes and percent-encodes string values', () => {
			expect(validateAndFormatKey({ Name: "O'Brien & Co" }, node, 'v4')).toBe(
				"Name='O''Brien%20%26%20Co'",
			);
			expect(validateAndFormatKey({ Name: 'Smith, John', Id: 1 }, node, 'v2')).toBe(
				"Name='Smith%2C%20John',Id=1",
			);
		});

		it.each(['ID)', 'a/b', 'Sales Order', "Name'", ''])(
			'rejects the key name %j, which would change the URL',
			(name) => {
				expect(() => validateAndFormatKey({ [name]: '1' }, node, 'v4')).toThrow(
					`Invalid key name in entity key: ${name}`,
				);
			},
		);

		it('accepts plain property names', () => {
			expect(validateAndFormatKey({ SalesOrder: '4711', Item_10: 10 }, node, 'v2')).toBe(
				"SalesOrder='4711',Item_10=10",
			);
		});

		it.each([
			['an array', ["1)/to_Items?$top=1&x=('"]],
			['null', null],
			['a nested object', { Inner: 1 }],
			['NaN', NaN],
			['Infinity', Infinity],
		])('rejects %s as a key value, which would change the URL', (_, value) => {
			expect(() =>
				validateAndFormatKey({ ID: value } as unknown as IDataObject, node, 'v4'),
			).toThrow('Invalid key value in entity key: ID');
		});

		it('accepts a boolean key value', () => {
			expect(validateAndFormatKey({ Active: true }, node, 'v4')).toBe('Active=true');
		});

		// A larger integer is already rounded when it gets here and would
		// address the neighbouring record
		it.each([Number('9007199254740993'), -Number('9007199254740993'), 1e21])(
			'rejects the integer %s, which JavaScript does not hold exactly, with the string hint',
			(value) => {
				let thrown: unknown;
				try {
					validateAndFormatKey({ ID: value }, node, 'v4');
				} catch (error) {
					thrown = error;
				}
				expect(thrown).toMatchObject({
					message: 'Invalid key value in entity key: ID',
					description: expect.stringContaining('pass such a key as a string'),
				});
			},
		);

		it('accepts the largest exact integer and a decimal key value', () => {
			expect(validateAndFormatKey({ ID: 9007199254740991, Rate: 1.5 }, node, 'v4')).toBe(
				'ID=9007199254740991,Rate=1.5',
			);
		});
	});

	describe('quoted literals containing = are simple keys', () => {
		it('does not split a quoted value on =', () => {
			expect(validateAndFormatKey("'A=B'", node, 'v2')).toBe("'A%3DB'");
			expect(validateAndFormatKey("Key1='a=b',Key2=7", node, 'v4')).toBe("Key1='a%3Db',Key2='7'");
		});
	});

	describe('percent-encoding of quoted key values', () => {
		it.each([
			["'ZZ?&'", "'ZZ%3F%26'"],
			["'ZZ#%'", "'ZZ%23%25'"],
			["'ZZ/N'", "'ZZ%2FN'"],
			["'A B'", "'A%20B'"],
			["'MÜLLE'", "'M%C3%9CLLE'"],
			["'O''Brien'", "'O''Brien'"],
			['ZZ-1_a', "'ZZ-1_a'"],
		])('encodes %s as %s in both versions', (input, expected) => {
			expect(validateAndFormatKey(input, node, 'v2')).toBe(expected);
			expect(validateAndFormatKey(input, node, 'v4')).toBe(expected);
		});

		it('leaves numbers and GUIDs alone', () => {
			expect(validateAndFormatKey('12345', node, 'v2', { ID: 'Edm.Int64' })).toBe('12345');
			expect(validateAndFormatKey(`guid'${GUID}'`, node, 'v2')).toBe(`guid'${GUID}'`);
			expect(validateAndFormatKey(GUID, node, 'v4')).toBe(GUID);
		});

		it('encodes each value of a composite key and keeps commas inside quotes', () => {
			expect(
				validateAndFormatKey("Key1='A B',Key2='c/d',Key3=7", node, 'v2', {
					Key1: 'Edm.String',
					Key2: 'Edm.String',
					Key3: 'Edm.Int32',
				}),
			).toBe("Key1='A%20B',Key2='c%2Fd',Key3=7");
			expect(validateAndFormatKey("Key1='A,B',Key2='C'", node, 'v4')).toBe("Key1='A%2CB',Key2='C'");
			expect(validateAndFormatKey(`Key1='x?y',Key2=guid'${GUID}'`, node, 'v4')).toBe(
				`Key1='x%3Fy',Key2=${GUID}`,
			);
		});

		it('encodes object keys after escaping quotes', () => {
			expect(validateAndFormatKey({ Name: "O'Brien & Co", Id: 7 }, node, 'v2')).toBe(
				"Name='O''Brien%20%26%20Co',Id=7",
			);
		});
	});
});

describe('parseEntityUrl (By URL modes)', () => {
	const base = 'https://sap.example.com/sap/opu/odata/sap/API_BUSINESS_PARTNER';

	it.each([
		[`${base}/Customers`, 'Customers', undefined],
		[`${base}/Customers/`, 'Customers', undefined],
		[`${base}/Customers?$top=1#frag`, 'Customers', undefined],
		[`${base}/Customers('ALFKI')`, 'Customers', "'ALFKI'"],
		[`${base}/Customers(%27ALFKI%27)?$select=ID`, 'Customers', "'ALFKI'"],
		[`${base}/Customers('ZZ%3F%26')`, 'Customers', "'ZZ?&'"],
		[`${base}/Customers('ZZ%252F')`, 'Customers', "'ZZ%2F'"],
		[`${base}/Customers('A(1)')`, 'Customers', "'A(1)'"],
		[`${base}/Customers('O''Brien')`, 'Customers', "'O''Brien'"],
		[`${base}/Items(OrderID=10248,ProductID=11)`, 'Items', 'OrderID=10248,ProductID=11'],
		[`${base}/Customers('A')/Orders`, 'Orders', undefined],
	])('parses %s', (url, entitySet, entityKey) => {
		const parts = parseEntityUrl(url, node);
		expect(parts.entitySet).toBe(entitySet);
		expect(parts.entityKey).toBe(entityKey);
		expect(parts.origin).toBe('https://sap.example.com');
	});

	it.each([
		[`${base}/Customers`, '/sap/opu/odata/sap/API_BUSINESS_PARTNER', []],
		[`${base}/Customers/?sap-client=100`, '/sap/opu/odata/sap/API_BUSINESS_PARTNER', ['100']],
		[
			`${base}/Customers('A')/Orders?SAP-Client=100&sap-client=200`,
			"/sap/opu/odata/sap/API_BUSINESS_PARTNER/Customers('A')",
			['100', '200'],
		],
	])('reads service path and SAP clients of %s', (url, servicePath, sapClients) => {
		expect(parseEntityUrl(url, node)).toMatchObject({ servicePath, sapClients });
	});

	it.each([
		['Customers', /Invalid entity URL/],
		['ftp://sap.example.com/svc/Customers', /only http and https/],
		['https://sap.example.com', /no path/],
		[`${base}/Customers('ZZ%E0')`, /invalid percent-encoding/],
		[`${base}/Customers(`, /incomplete key/],
		[`${base}/Customers()`, /incomplete key/],
	])('rejects %s', (url, message) => {
		expect(() => parseEntityUrl(url, node)).toThrow(message);
	});
});

describe('validateAndFormatKey with OData literals', () => {
	it.each([
		[
			'v4',
			"ControllingArea='0001',CostCenter='N8NT931692',ValidityEndDate=9999-12-31",
			"ControllingArea='0001',CostCenter='N8NT931692',ValidityEndDate=9999-12-31",
		],
		[
			'v4',
			"Key='A',ValidFrom=2026-12-31T10:00:00+01:00",
			"Key='A',ValidFrom=2026-12-31T10:00:00%2B01:00",
		],
		[
			'v4',
			"Key='A',ValidFrom=2026-12-31T10:00:00%2B01:00",
			"Key='A',ValidFrom=2026-12-31T10:00:00%2B01:00",
		],
		[
			'v4',
			"Key='A',ValidFrom=2026-12-31T10:00:00-05:00",
			"Key='A',ValidFrom=2026-12-31T10:00:00-05:00",
		],
		['v4', "Key='A',Start=10:15:00", "Key='A',Start=10:15:00"],
		['v4', "Key='A',Flag=true", "Key='A',Flag=true"],
		['v4', "Key='A',Amount=-1.5e3", "Key='A',Amount=-1.5e3"],
		['v4', "Key='A',Amount=+5", "Key='A',Amount=%2B5"],
		['v4', "Key='A',Span=duration'P1DT2H'", "Key='A',Span=duration'P1DT2H'"],
		[
			'v2',
			"Key='A',ValidTo=datetime'2026-12-31T00:00:00'",
			"Key='A',ValidTo=datetime'2026-12-31T00:00:00'",
		],
		[
			'v2',
			"Key='A',Changed=datetimeoffset'2026-12-31T10:00:00+01:00'",
			"Key='A',Changed=datetimeoffset'2026-12-31T10:00:00%2B01:00'",
		],
		['v2', "Key='A',Start=time'PT09H15M00S'", "Key='A',Start=time'PT09H15M00S'"],
		['v2', "Key='A',Id=123L,Price=1.5M", "Key='A',Id='123L',Price='1.5M'"],
		['v2', "Key='A',Raw=X'0AFF'", "Key='A',Raw=X'0AFF'"],
		['v2', "Key='2026-12-31',Flag=false", "Key='2026-12-31',Flag=false"],
	] as const)('%s %s → %s', (version, key, expected) => {
		expect(validateAndFormatKey(key, node, version)).toBe(expected);
	});

	it.each([
		['v2', "datetime'2026-12-31T00:00:00'", "datetime'2026-12-31T00:00:00'"],
		[
			'v2',
			"datetimeoffset'2026-12-31T10:00:00+01:00'",
			"datetimeoffset'2026-12-31T10:00:00%2B01:00'",
		],
		['v2', "time'PT09H15M00S'", "time'PT09H15M00S'"],
		['v2', '123L', "'123L'"],
		['v2', '100D', "'100D'"],
		['v4', '123L', "'123L'"],
		['v4', "duration'P1D'", "duration'P1D'"],
	] as const)('simple key %s %s → %s', (version, key, expected) => {
		expect(validateAndFormatKey(key, node, version)).toBe(expected);
	});

	it.each([
		['123L', { ID: 'Edm.Int64' }, '123L'],
		['15M', { ID: 'Edm.Decimal' }, '15M'],
		['100D', { ID: 'Edm.Double' }, '100D'],
		['100D', { ID: 'Edm.String' }, "'100D'"],
		["Key='A',Id=123L", { Key: 'Edm.String', Id: 'Edm.Int64' }, "Key='A',Id=123L"],
		["Key='A',Id=123L", { Key: 'Edm.String', Id: 'Edm.String' }, "Key='A',Id='123L'"],
	] as const)('V2 suffixed number %s with types %j → %s', (key, types, expected) => {
		expect(validateAndFormatKey(key, node, 'v2', types)).toBe(expected);
	});

	const GUID_LIKE = '12345678-abcd-ef01-2345-6789abcdef01';
	it.each([
		['v2', 'ID=100D', "ID='100D'"],
		['v4', 'ID=100D', "ID='100D'"],
		['v2', 'ID=1e5', "ID='1e5'"],
		['v4', 'ID=1e5', "ID='1e5'"],
		['v2', 'ID=true', "ID='true'"],
		['v4', 'ID=true', "ID='true'"],
		['v4', 'ID=2026-12-31T10:00:00%2B01:00', "ID='2026-12-31T10%3A00%3A00%2B01%3A00'"],
		['v2', `ID=${GUID_LIKE}`, `ID='${GUID_LIKE}'`],
		['v2', GUID_LIKE, `'${GUID_LIKE}'`],
		['v4', GUID_LIKE, `'${GUID_LIKE}'`],
	] as const)('quotes %s %s for a key declared as Edm.String', (version, key, expected) => {
		expect(validateAndFormatKey(key, node, version, { ID: 'Edm.String' })).toBe(expected);
	});

	it('keeps the GUID literal for a key declared as Edm.Guid', () => {
		const types = { ID: 'Edm.Guid' };
		expect(validateAndFormatKey(GUID_LIKE, node, 'v2', types)).toBe(`guid'${GUID_LIKE}'`);
		expect(validateAndFormatKey(GUID_LIKE, node, 'v4', types)).toBe(GUID_LIKE);
	});

	it('keeps the convenience rule for simple keys that look like dates or booleans', () => {
		expect(validateAndFormatKey('2024-01-01', node, 'v4')).toBe("'2024-01-01'");
		expect(validateAndFormatKey('true', node, 'v4')).toBe("'true'");
	});

	it('still encodes URL syntax inside quoted string parts', () => {
		expect(validateAndFormatKey("Key='A+B?',ValidTo=2026-12-31", node, 'v4')).toBe(
			"Key='A%2BB%3F',ValidTo=2026-12-31",
		);
	});
});

describe('extractResult', () => {
	it('returns the entries of a V4 collection and of a V2 results wrapper', () => {
		expect(extractResult({ '@odata.context': '$metadata#Rows', value: [{ ID: 1 }] })).toEqual([
			{ ID: 1 },
		]);
		expect(extractResult({ d: { results: [{ ID: 1 }] } })).toEqual([{ ID: 1 }]);
	});

	it('returns the scalar result of an operation', () => {
		expect(extractResult({ '@odata.context': '$metadata#Edm.Int32', value: 7 })).toBe(7);
	});

	it.each([
		{ '@odata.context': '$metadata#Rows/$entity', ID: 1, value: 42, unit: 'kg' },
		{ ID: 1, value: 42, unit: 'kg' },
		{ '@odata.context': '$metadata#Rows/$entity', value: [1, 2] },
		{ d: { ID: 1, value: 42 } },
	])('keeps an entity with a property named value %#', (response) => {
		expect(extractResult(response)).toEqual('d' in response ? response.d : response);
	});
});

describe('validateAndFormatKey with a key of digits', () => {
	it.each(['v2', 'v4'] as const)('quotes digits for an Edm.String key on %s', (version) => {
		expect(validateAndFormatKey('11', node, version, { BusinessPartner: 'Edm.String' })).toBe(
			"'11'",
		);
		expect(validateAndFormatKey('0000000011', node, version, { Material: 'Edm.String' })).toBe(
			"'0000000011'",
		);
	});

	it.each([
		'Edm.Byte',
		'Edm.SByte',
		'Edm.Int16',
		'Edm.Int32',
		'Edm.Int64',
		'Edm.Decimal',
		'Edm.Double',
		'Edm.Single',
	])('sends digits as a number for an %s key', (type) => {
		expect(validateAndFormatKey('11', node, 'v4', { ID: type })).toBe('11');
	});

	it('quotes digits when the key type is not known', () => {
		expect(validateAndFormatKey('11', node, 'v2')).toBe("'11'");
		expect(validateAndFormatKey('11', node, 'v4', { ID: '' })).toBe("'11'");
		expect(validateAndFormatKey('11', node, 'v4', { ID: 'Edm.Guid' })).toBe("'11'");
	});

	it('uses the type of each property in a composite key', () => {
		const types = { SalesOrder: 'Edm.String', SalesOrderItem: 'Edm.Int32' };
		expect(validateAndFormatKey('SalesOrder=4711,SalesOrderItem=10', node, 'v2', types)).toBe(
			"SalesOrder='4711',SalesOrderItem=10",
		);
		expect(validateAndFormatKey('SalesOrder=4711,Other=10', node, 'v2', types)).toBe(
			"SalesOrder='4711',Other='10'",
		);
		expect(validateAndFormatKey('SalesOrder=4711,SalesOrderItem=10', node, 'v4')).toBe(
			"SalesOrder='4711',SalesOrderItem='10'",
		);
	});

	it('trims the name and value of each part of a composite key', () => {
		const types = { ID: 'Edm.Int32', Year: 'Edm.Int32' };
		expect(validateAndFormatKey('ID=1, Year=2024', node, 'v4', types)).toBe('ID=1,Year=2024');
		expect(validateAndFormatKey('ID = 1 , Year = 2024', node, 'v2', types)).toBe('ID=1,Year=2024');
	});

	it('keeps the spaces inside a quoted value of a composite key', () => {
		expect(
			validateAndFormatKey("ID=1, City=' New York '", node, 'v4', { ID: 'Edm.Int32', City: '' }),
		).toBe("ID=1,City='%20New%20York%20'");
	});

	it('does not use the type of a composite key for a simple value', () => {
		const types = { SalesOrder: 'Edm.Int32', SalesOrderItem: 'Edm.Int32' };
		expect(validateAndFormatKey('4711', node, 'v2', types)).toBe("'4711'");
	});

	it('keeps a value that the user quoted', () => {
		expect(validateAndFormatKey("'11'", node, 'v2', { ID: 'Edm.Int32' })).toBe("'11'");
	});
});

describe('validateAndParseJson for Data and Parameters', () => {
	it('parses a JSON object given as text or as an object from an expression', () => {
		expect(validateAndParseJson('{"Name":"A"}', 'Data', node)).toEqual({ Name: 'A' });
		expect(validateAndParseJson({ Name: 'A' }, 'Data', node)).toEqual({ Name: 'A' });
	});

	it.each([
		['text', '[{"a":1}]'],
		['an object from an expression', [{ a: 1 }]],
	])('rejects an array given as %s', (_label, input) => {
		expect(() => validateAndParseJson(input, 'Data', node)).toThrow(
			'Data must be a JSON object such as {"Name": "Value"}, not an array',
		);
	});

	it('rejects a forbidden property name in an object from an expression', () => {
		const input = JSON.parse('{"Name":"A","Nested":{"__proto__":{"polluted":true}}}');
		expect(() => validateAndParseJson(input, 'Data', node)).toThrow(
			'Forbidden property name: __proto__',
		);
	});

	it('rejects an object from an expression that is nested too deeply', () => {
		let deep: IDataObject = { Leaf: 1 };
		for (let level = 0; level < 110; level++) deep = { Child: deep };
		expect(() => validateAndParseJson(deep, 'Data', node)).toThrow(/too deeply nested/);
	});

	it.each(['', '   '])('rejects the empty text %j', (input) => {
		expect(() => validateAndParseJson(input, 'Parameters', node)).toThrow(
			'Parameters cannot be empty',
		);
	});
});
