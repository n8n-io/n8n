import { isValidFixedInputValue, type McpServerToolFieldType } from '../mcp-server.schema';

describe('isValidFixedInputValue', () => {
	it.each<[McpServerToolFieldType, unknown, boolean]>([
		['string', 'acme', true],
		['string', '', true],
		['string', null, true],
		['string', 42, false],
		['number', 30, true],
		['number', 0, true],
		['number', -3.5, true],
		['number', null, true],
		['number', Number.NaN, false],
		['number', Number.POSITIVE_INFINITY, false],
		['number', '30', false],
		['boolean', true, true],
		['boolean', false, true],
		['boolean', null, true],
		['boolean', 'true', false],
		['array', ['a', 1], true],
		['array', [], true],
		['array', null, true],
		['array', [Number.POSITIVE_INFINITY], false],
		['array', [{ nested: Number.NaN }], false],
		['array', { a: 1 }, false],
		['object', { env: 'prod' }, true],
		['object', {}, true],
		['object', null, true],
		['object', { limit: Number.POSITIVE_INFINITY }, false],
		['object', ['a'], false],
		['any', 'text', true],
		['any', 42, true],
		['any', true, true],
		['any', null, true],
		['any', [1, 2], true],
		['any', { a: 1 }, true],
		['any', Number.POSITIVE_INFINITY, false],
		['any', { nested: [Number.NEGATIVE_INFINITY] }, false],
		// Express parses 1e400 in a request body to Infinity.
		['array', JSON.parse('[1e400]'), false],
		['object', JSON.parse('{"a":1e400}'), false],
		['any', JSON.parse('1e400'), false],
	])('validates %s with %j -> %s', (type, value, expected) => {
		expect(isValidFixedInputValue(value, type)).toBe(expected);
	});
});
