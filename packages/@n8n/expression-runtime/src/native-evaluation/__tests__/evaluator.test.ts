import { evaluateNatively } from '..';
import type { NativeEvaluationData, NativeEvaluationHost } from '..';

const dataOf = (json: Record<string, unknown>): NativeEvaluationData => ({
	$json: json,
	$node: {},
	$: () => undefined,
});

const host: NativeEvaluationHost = {
	extend: () => undefined,
	isExpressionError: () => false,
};

describe('native evaluation work accounting', () => {
	it('falls back to the engine when toSorted() runs on a large array of empty strings', () => {
		const list = new Array<string>(500_000).fill('');

		const result = evaluateNatively('{{ $json.list.toSorted().length }}', dataOf({ list }), host);

		expect(result).toEqual({
			handled: false,
			fallbackReason: 'too_much_work',
		});
	});

	it('evaluates toSorted() natively for small arrays containing empty strings', () => {
		expect(evaluateNatively('{{ $json.list.toSorted() }}', dataOf({ list: [] }), host)).toEqual({
			handled: true,
			value: [],
		});

		expect(
			evaluateNatively('{{ $json.list.toSorted() }}', dataOf({ list: ['b', '', 'a', ''] }), host),
		).toEqual({
			handled: true,
			value: ['', '', 'a', 'b'],
		});
	});
});
