import { evaluateNatively } from '..';
import type { NativeEvaluationData, NativeEvaluationHost } from '..';

const dataOf = (
	json: Record<string, unknown>,
	overrides: Partial<NativeEvaluationData> = {},
): NativeEvaluationData => ({
	$json: json,
	$node: {},
	$: () => undefined,
	...overrides,
});

const host: NativeEvaluationHost = {
	extend: () => undefined,
	isExpressionError: () => false,
};

describe('native evaluation optional call semantics', () => {
	describe('non-optional member with optional call (`a.m?.()`)', () => {
		it.each([null, undefined])(
			'does not short-circuit an iterator call on a %s receiver',
			(receiver) => {
				const result = evaluateNatively(
					"{{ $json.a.map?.(x => x) ?? 'fallback' }}",
					dataOf({ a: receiver }),
					host,
				);

				expect(result).toEqual({ handled: true, value: undefined });
			},
		);

		it.each([null, undefined])(
			'does not short-circuit a native method call on a %s receiver',
			(receiver) => {
				const result = evaluateNatively(
					"{{ $json.a.toUpperCase?.() ?? 'fallback' }}",
					dataOf({ a: receiver }),
					host,
				);

				expect(result).toEqual({ handled: true, value: undefined });
			},
		);

		it.each([null, undefined])(
			'does not short-circuit a time root call on a %s receiver',
			(receiver) => {
				const result = evaluateNatively(
					"{{ $now.toMillis?.() ?? 'fallback' }}",
					dataOf({}, { $now: receiver }),
					host,
				);

				expect(result).toEqual({ handled: true, value: undefined });
			},
		);

		it.each([null, undefined])(
			'does not short-circuit a node ref call on a %s receiver',
			(receiver) => {
				const result = evaluateNatively(
					"{{ $input.all?.() ?? 'fallback' }}",
					dataOf({}, { $input: receiver }),
					host,
				);

				expect(result).toEqual({ handled: true, value: undefined });
			},
		);

		it('evaluates natively when the receiver has the method', () => {
			expect(
				evaluateNatively('{{ $json.a.map?.(x => x + 1) }}', dataOf({ a: [1, 2] }), host),
			).toEqual({ handled: true, value: [2, 3] });

			expect(evaluateNatively('{{ $json.a.toUpperCase?.() }}', dataOf({ a: 'foo' }), host)).toEqual(
				{ handled: true, value: 'FOO' },
			);
		});

		it('falls back to the engine when a non-nullish receiver lacks the method', () => {
			expect(
				evaluateNatively("{{ $json.a.map?.(x => x) ?? 'fallback' }}", dataOf({ a: 123 }), host),
			).toEqual({ handled: false, fallbackReason: 'unsupported_method' });

			expect(
				evaluateNatively("{{ $json.a.toUpperCase?.() ?? 'fallback' }}", dataOf({ a: 123 }), host),
			).toEqual({ handled: false, fallbackReason: 'unsupported_method' });
		});

		it('short-circuits earlier optional hops but still throws on a later nullish receiver', () => {
			expect(
				evaluateNatively("{{ $json.a?.b.map?.(x => x) ?? 'fallback' }}", dataOf({ a: null }), host),
			).toEqual({ handled: true, value: 'fallback' });

			expect(
				evaluateNatively(
					"{{ $json.a?.b.map?.(x => x) ?? 'fallback' }}",
					dataOf({ a: { b: null } }),
					host,
				),
			).toEqual({ handled: true, value: undefined });
		});
	});

	describe('optional member (`a?.m()` and `a?.m?.()`)', () => {
		it.each([
			"{{ $json.a?.map(x => x) ?? 'fallback' }}",
			"{{ $json.a?.map?.(x => x) ?? 'fallback' }}",
			"{{ $json.a?.toUpperCase() ?? 'fallback' }}",
			"{{ $json.a?.toUpperCase?.() ?? 'fallback' }}",
		])('short-circuits %s on a null receiver', (expression) => {
			expect(evaluateNatively(expression, dataOf({ a: null }), host)).toEqual({
				handled: true,
				value: 'fallback',
			});
		});
	});
});
