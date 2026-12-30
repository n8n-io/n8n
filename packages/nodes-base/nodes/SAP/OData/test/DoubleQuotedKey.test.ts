import type { INode } from 'n8n-workflow';
import { parseEntityUrl, validateAndFormatKey } from '../helpers/StrategyHelpers';
import { validateEntityKey } from '../helpers/SecurityUtils';
import { sapODataProperties } from '../resources';

// Double quotes are no OData literal. A simple key "abc" was sent as
// '%22abc%22'; it is now rejected with a hint, in the editor and at run time.
const node: INode = {
	id: 'dq',
	name: 'SAP OData',
	type: 'sapOData',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};
const HINT =
	/double quotes, which are not an OData literal\. Use single quotes \('ABC'\) or pass the key as an object/;

describe('entity keys in double quotes', () => {
	it.each(['v2', 'v4'] as const)('rejects "abc" as a simple key on %s with a hint', (version) => {
		expect(() => validateAndFormatKey('"abc"', node, version)).toThrow(HINT);
		expect(() => validateAndFormatKey('""', node, version)).toThrow(HINT);
	});

	it('still formats single-quoted, bare and typed keys as before', () => {
		expect(validateAndFormatKey("'abc'", node, 'v2')).toBe("'abc'");
		expect(validateAndFormatKey('abc', node, 'v2')).toBe("'abc'");
		expect(validateAndFormatKey('\'say "hi"\'', node, 'v2')).toBe("'say%20%22hi%22'");
		expect(validateAndFormatKey("guid'0a71e5d7-e655-1eea-a8ad-4250e12b7e5e'", node, 'v2')).toBe(
			"guid'0a71e5d7-e655-1eea-a8ad-4250e12b7e5e'",
		);
	});

	it('keeps the object form for values that contain a double quote', () => {
		expect(validateAndFormatKey({ Key: '"abc"' }, node, 'v2')).toBe("Key='%22abc%22'");
	});

	it('rejects a double-quoted composite value as before', () => {
		expect(() => validateAndFormatKey('Key="abc"', node, 'v2')).toThrow();
	});

	it('rejects the key in validateEntityKey as well', () => {
		expect(() => validateEntityKey('"abc"', node)).toThrow();
		expect(validateEntityKey("'abc'", node)).toBe("'abc'");
	});

	it.each([
		'https://sap.example.test/sap/opu/odata/sap/SRV/Customers("abc")',
		'https://sap.example.test/sap/opu/odata/sap/SRV/Customers(%22abc%22)',
	])('rejects the key taken from the URL %s', (url) => {
		const key = parseEntityUrl(url, node).entityKey!;
		expect(() => validateAndFormatKey(key, node, 'v2')).toThrow(HINT);
	});

	it('is refused by the By ID editor check, while single quotes pass', () => {
		const entityKey = sapODataProperties.find((property) => property.name === 'entityKey');
		const byId = (entityKey?.modes ?? []).find((mode) => mode.name === 'id');
		const rule = byId?.validation?.find(
			(entry) => typeof entry === 'object' && entry.type === 'regex',
		) as { properties: { regex: string; errorMessage: string } } | undefined;
		const pattern = new RegExp(rule!.properties.regex);
		expect(pattern.test('"abc"')).toBe(false);
		expect(pattern.test("'abc'")).toBe(true);
		expect(pattern.test('abc')).toBe(true);
		expect(pattern.test('\'say "hi"\'')).toBe(true);
		expect(rule!.properties.errorMessage).toMatch(/double quotes are not an OData literal/);
	});
});
