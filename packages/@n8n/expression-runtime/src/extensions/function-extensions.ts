import { average as aAverage } from './array-extensions';
import { ExpressionExtensionError } from './expression-extension-error';

// Define an own data field rather than assigning through an inherited setter.
function defineField(target: Record<string, unknown>, key: PropertyKey, value: unknown): void {
	Object.defineProperty(target, key, {
		value,
		writable: true,
		enumerable: true,
		configurable: true,
	});
}

const min = Math.min;
const max = Math.max;

const numberList = (start: number, end: number): number[] => {
	const size = Math.abs(start - end) + 1;
	const arr = new Array<number>(size);

	let curr = start;
	for (let i = 0; i < size; i++) {
		if (start < end) {
			arr[i] = curr++;
		} else {
			arr[i] = curr--;
		}
	}

	return arr;
};

const zip = (keys: unknown[], values: unknown[]): unknown => {
	if (!Array.isArray(keys) || !Array.isArray(values)) {
		throw new ExpressionExtensionError('keys and values must be arrays');
	}
	if (keys.length !== values.length) {
		throw new ExpressionExtensionError('keys and values not of equal length');
	}
	const result: Record<string, unknown> = {};
	for (let i = 0; i < keys.length; i++) {
		defineField(result, keys[i] as PropertyKey, values[i]);
	}
	return result;
};

const average = (...args: number[]) => {
	return aAverage(args);
};

const not = (value: unknown): boolean => {
	return !value;
};

const DOT_SEGMENT = /(^|[/\\])\.{1,2}([/\\]|$)/;

function encodePathSegment(input: unknown): string {
	if (input === null || input === undefined) {
		throw new ExpressionExtensionError('Invalid identifier: a value is required');
	}

	const value = String(input);
	if (value === '' || DOT_SEGMENT.test(value)) {
		throw new ExpressionExtensionError(`Invalid identifier: "${value}" is not allowed`);
	}

	return encodeURIComponent(value);
}

function toPathSegment(input: unknown): string {
	try {
		return encodePathSegment(input);
	} catch (error) {
		if (error instanceof ExpressionExtensionError) throw error;
		// DIVERGENCE from packages/workflow/src/extensions/extended-functions.ts:
		// the host wrapper passes on the native message. The isolate E() handler
		// rethrows only expression errors, so no other error must leave this helper.
		throw new ExpressionExtensionError('Invalid identifier: the value cannot be encoded');
	}
}

function ifEmpty<T, V>(value: V, defaultValue: T) {
	if (arguments.length !== 2) {
		// DIVERGENCE from packages/workflow/src/extensions/extended-functions.ts:
		// The original throws ExpressionError (from ExecutionBaseError). The runtime
		// uses ExpressionExtensionError because the full ExpressionError class is not
		// available in the extensions layer — only a minimal shim exists in safe-globals.
		throw new ExpressionExtensionError(
			'expected two arguments (value, defaultValue) for this function',
		);
	}
	if (value === undefined || value === null || value === '') {
		return defaultValue;
	}
	if (typeof value === 'object') {
		if (Array.isArray(value) && !value.length) {
			return defaultValue;
		}
		if (!Object.keys(value).length) {
			return defaultValue;
		}
	}
	return value;
}

ifEmpty.doc = {
	name: 'ifEmpty',
	description:
		'Returns the default value if the value is empty. Empty values are undefined, null, empty strings, arrays without elements and objects without keys.',
	returnType: 'any',
	args: [
		{ name: 'value', type: 'any' },
		{ name: 'defaultValue', type: 'any' },
	],
	docURL: 'https://docs.n8n.io/code/builtin/convenience',
};

export const extendedFunctions = {
	min,
	max,
	not,
	average,
	numberList,
	zip,
	toPathSegment,
	$min: min,
	$max: max,
	$average: average,
	$not: not,
	$ifEmpty: ifEmpty,
};
