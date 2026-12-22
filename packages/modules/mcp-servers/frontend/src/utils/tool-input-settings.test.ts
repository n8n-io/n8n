import {
	areInputSettingsEqual,
	areJsonValuesEqual,
	defaultFixedInputValue,
	formatFixedInputValue,
	formatReadonlyFixedValue,
	parseFixedInputValue,
	parseInputChoices,
} from './tool-input-settings';

describe('tool-input-settings', () => {
	it('keeps the declared type of each choice', () => {
		expect(parseInputChoices(['0', '1'], 'string')).toEqual(['0', '1']);
		expect(parseInputChoices(['0', '1'], 'number')).toEqual([0, 1]);
		expect(parseInputChoices(['true', 'false'], 'boolean')).toEqual([true, false]);
	});

	it('picks the default fixed value for each input type', () => {
		expect(defaultFixedInputValue('string')).toBe('');
		expect(defaultFixedInputValue('boolean')).toBe(false);
		expect(defaultFixedInputValue('number')).toBeNull();
		expect(defaultFixedInputValue('array')).toBeNull();
		expect(defaultFixedInputValue('object')).toBeNull();
		expect(defaultFixedInputValue('any')).toBeNull();
	});

	it.each([
		['string', '  hello  ', { ok: true, value: '  hello  ' }],
		['string', '', { ok: true, value: '' }],
		['number', '42', { ok: true, value: 42 }],
		['number', ' -3.5 ', { ok: true, value: -3.5 }],
		['number', '', { ok: false }],
		['number', '   ', { ok: false }],
		['number', 'abc', { ok: false }],
		['number', 'Infinity', { ok: false }],
		['boolean', 'true', { ok: true, value: true }],
		['boolean', 'FALSE', { ok: true, value: false }],
		['boolean', '', { ok: true, value: null }],
		['boolean', 'yes', { ok: false }],
		['array', '["a", 1]', { ok: true, value: ['a', 1] }],
		['array', '', { ok: false }],
		['array', '   ', { ok: false }],
		['array', '{"a": 1}', { ok: false }],
		['array', '[1,', { ok: false }],
		['array', '[1e400]', { ok: false }],
		['array', '[{"nested": -1e400}]', { ok: false }],
		['object', '{"env": "prod"}', { ok: true, value: { env: 'prod' } }],
		['object', '', { ok: false }],
		['object', '   ', { ok: false }],
		['object', '["a"]', { ok: false }],
		['object', 'null', { ok: false }],
		['object', '{"limit": 1e400}', { ok: false }],
		['any', '"hello"', { ok: true, value: 'hello' }],
		['any', '42', { ok: true, value: 42 }],
		['any', 'true', { ok: true, value: true }],
		['any', 'null', { ok: true, value: null }],
		['any', '[1, 2]', { ok: true, value: [1, 2] }],
		['any', '{"a": 1}', { ok: true, value: { a: 1 } }],
		['any', '', { ok: false }],
		['any', '   ', { ok: false }],
		['any', 'unquoted', { ok: false }],
		['any', '1e400', { ok: false }],
		['any', '{"nested": [1e400]}', { ok: false }],
	] as const)('parses %s raw %j -> %j', (type, raw, expected) => {
		expect(parseFixedInputValue(raw, type)).toEqual(expected);
	});

	it('formats fixed values for editing and read-only display', () => {
		expect(formatFixedInputValue('eu', 'string')).toBe('eu');
		expect(formatFixedInputValue(null, 'string')).toBe('');
		expect(formatFixedInputValue(30, 'number')).toBe('30');
		expect(formatFixedInputValue(['a', 'b'], 'array')).toBe('["a","b"]');
		expect(formatFixedInputValue({ a: 1 }, 'object')).toBe('{"a":1}');
		expect(formatFixedInputValue('hello', 'any')).toBe('"hello"');
		expect(formatFixedInputValue(null, 'any')).toBe('');

		expect(formatReadonlyFixedValue('', 'string')).toBeNull();
		expect(formatReadonlyFixedValue('eu', 'string')).toBe('eu');
		expect(formatReadonlyFixedValue(null, 'number')).toBe('null');
		expect(formatReadonlyFixedValue(true, 'boolean')).toBe('true');
		expect(formatReadonlyFixedValue('hello', 'any')).toBe('"hello"');
	});

	it('compares JSON values and input settings structurally', () => {
		expect(areJsonValuesEqual({ a: 1, b: [true, 'x'] }, { b: [true, 'x'], a: 1 })).toBe(true);
		expect(areJsonValuesEqual({ a: 1 }, { a: 2 })).toBe(false);
		expect(areJsonValuesEqual([1, 2], [1, 3])).toBe(false);

		expect(
			areInputSettingsEqual(
				{ mode: 'ai', description: 'ID', required: true },
				{ mode: 'ai', description: 'ID', required: true },
			),
		).toBe(true);
		expect(
			areInputSettingsEqual(
				{ mode: 'ai', description: 'ID', required: true },
				{ mode: 'fixed', value: '123' },
			),
		).toBe(false);
		expect(
			areInputSettingsEqual(
				{ mode: 'fixed', value: { tier: 1 } },
				{ mode: 'fixed', value: { tier: 1 } },
			),
		).toBe(true);
	});
});
