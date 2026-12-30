import { describe, it, expect } from 'vitest';

import { ExpressionExtensionError } from '../expression-extension-error';
import { extendedFunctions } from '../function-extensions';

const zip = extendedFunctions.zip;
const toPathSegment = extendedFunctions.toPathSegment;

describe('zip', () => {
	it('should pair keys with values', () => {
		expect(zip(['test1', 'test2', 'test3'], [1, 2, 3])).toEqual({
			test1: 1,
			test2: 2,
			test3: 3,
		});
	});

	it('should treat a key named __proto__ as an ordinary field', () => {
		const result = zip(['__proto__'], [{ marker: 'set' }]) as Record<string, unknown>;

		expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
		expect(Object.prototype.hasOwnProperty.call(result, '__proto__')).toBe(true);
		expect(({} as Record<string, unknown>).marker).toBeUndefined();
	});
});

describe('toPathSegment', () => {
	it('encodes a value as one path segment', () => {
		expect(toPathSegment('a/b c')).toBe('a%2Fb%20c');
	});

	it.each(['', '.', '..', null, undefined])('rejects %s', (input) => {
		expect(() => toPathSegment(input)).toThrow('Invalid identifier');
	});

	it.each(['../x', 'a/../b', '..\\x', './x', 'x/..'])(
		'should reject a value with a dot segment: %s',
		(input) => {
			expect(() => toPathSegment(input)).toThrow('is not allowed');
		},
	);

	it.each([
		['string', '\ud800'],
		['object', { toString: 1 }],
	])('rejects a value that cannot be encoded: %s', (_name, input) => {
		const encode = () => toPathSegment(input);

		expect(encode).toThrow(ExpressionExtensionError);
		expect(encode).toThrow('Invalid identifier: the value cannot be encoded');
	});

	it.each(['a..b', '...', 'v1.0'])('should accept a value without a dot segment: %s', (input) => {
		expect(toPathSegment(input)).toBe(input);
	});
});
