import {
	MAX_RESULT_LENGTH,
	MAX_WORK,
	evaluateNatively,
	isNativelyEvaluable,
	nativeSkeleton,
} from '..';
import type { NativeEvaluationData, NativeEvaluationHost } from '..';

class HostExpressionError extends Error {}

const dataOf = (overrides: Record<string, unknown>): NativeEvaluationData => ({
	$json: {},
	$node: {},
	$: () => undefined,
	...overrides,
});

const host: NativeEvaluationHost = {
	extend: () => undefined,
	isExpressionError: (error) => error instanceof HostExpressionError,
};

const evaluate = (expression: string, data: Record<string, unknown>) =>
	evaluateNatively(expression, dataOf(data), host);

describe('native evaluation of $items()', () => {
	const items = [{ json: { n: 1 } }, { json: { n: 2 } }];

	it('reads the items that the host gives', () => {
		const $items = () => items;

		expect(evaluate('{{ $items().length }}', { $items })).toEqual({ handled: true, value: 2 });
		expect(evaluate('{{ $items()[1].json.n }}', { $items })).toEqual({ handled: true, value: 2 });
		expect(evaluate('{{ $items().map(i => i.json.n) }}', { $items })).toEqual({
			handled: true,
			value: [1, 2],
		});
	});

	it('calls the host with no argument for the previous node, and with the node name otherwise', () => {
		const $items = vi.fn().mockReturnValue(items);

		evaluate('{{ $items().length }}', { $items });
		evaluate("{{ $items('Source').length }}", { $items });
		evaluate("{{ $items('').length }}", { $items });

		expect($items.mock.calls).toEqual([[undefined], ['Source'], ['']]);
	});

	it('rethrows an expression error of the host', () => {
		const error = new HostExpressionError("Referenced node doesn't exist");
		const $items = () => {
			throw error;
		};

		expect(() => evaluate("{{ $items('Missing').length }}", { $items })).toThrow(error);
	});

	it.each([
		['the data has no $items', {}, 'unsupported_method'],
		['$items is not a function', { $items: items }, 'unsupported_method'],
		['the host gives no array', { $items: () => ({ length: 2 }) }, 'unsupported_type'],
		[
			'the host gives more items than a result can hold',
			{ $items: () => new Array<number>(MAX_RESULT_LENGTH + 1) },
			'too_large',
		],
	])('hands off to the engine when %s', (_name, data, fallbackReason) => {
		expect(evaluate('{{ $items().length }}', data)).toEqual({ handled: false, fallbackReason });
	});

	it('reads as many items as a result can hold', () => {
		const $items = () => new Array<number>(MAX_RESULT_LENGTH);

		expect(evaluate('{{ $items().length }}', { $items })).toEqual({
			handled: true,
			value: MAX_RESULT_LENGTH,
		});
	});

	// The host does not copy the items, so the item count does not add work per call.
	it('stays native when a callback body calls $items() over many items', () => {
		const manyItems = new Array<number>(MAX_RESULT_LENGTH).fill(0);
		const calls = MAX_WORK / MAX_RESULT_LENGTH + 2;
		const data = {
			$json: { list: new Array<number>(calls).fill(0) },
			$items: () => manyItems,
		};

		expect(evaluate('{{ $json.list.some(n => $items().length === -1) }}', data)).toEqual({
			handled: true,
			value: false,
		});
	});

	it.each([
		"{{ $items('Source', 0) }}",
		"{{ $items('Source', 0, 0) }}",
		"{{ $items('Source', 'Other') }}",
		'{{ $items($json.name) }}',
		'{{ $items(1) }}',
		'{{ $items(`Source`) }}',
		"{{ $items('__proto__') }}",
		'{{ $items(...[]) }}',
		'{{ $items }}',
		'{{ $items.length }}',
		'{{ $items?.() }}',
		'{{ $items/* c */() }}',
		'{{ $other() }}',
		'{{ $json.list.map($items => 1) }}',
	])('leaves %s to the engine', (expression) => {
		expect(isNativelyEvaluable(expression)).toBe(false);
	});

	it.each([
		['{{ $items().length }}', '{{ $items().length }}'],
		["{{ $items('Node A').length }}", '{{ $items(<str>).length }}'],
	])('masks the node name in the skeleton of %s', (expression, skeleton) => {
		expect(nativeSkeleton(expression)).toBe(skeleton);
	});
});
