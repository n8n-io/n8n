import {
	HostCallError,
	MemoryLimitError,
	RuntimeRestartingError,
	TimeoutError,
} from '@n8n/expression-runtime';

import { ExpressionEngineError, ExpressionError, IsolateError } from '../src/errors';
import { Expression } from '../src/expression';

const engine = process.env.N8N_EXPRESSION_ENGINE;
const isIsolated = engine === 'vm' || engine === 'quickjs';

describe('Expression.withStandaloneResolver', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('resolves an expression against the data it receives', async () => {
		const result = await Expression.withStandaloneResolver(
			async (resolve) =>
				await resolve('{{ $claims.groups.includes("admin") }}', {
					$claims: { groups: ['admin', 'dev'] },
				}),
		);

		expect(result).toBe(true);
	});

	it('returns arrays and strings from the data', async () => {
		const result = await Expression.withStandaloneResolver(async (resolve) => ({
			scopes: await resolve('{{ $claims.scp }}', { $claims: { scp: ['a', 'b'] } }),
			name: await resolve('{{ $claims.given }} {{ $claims.family }}', {
				$claims: { given: 'Ada', family: 'Lovelace' },
			}),
		}));

		expect(result).toEqual({ scopes: ['a', 'b'], name: 'Ada Lovelace' });
	});

	it('evaluates in the selected engine', async () => {
		const double = vi.fn((n: number) => n * 2);

		const result = await Expression.withStandaloneResolver(
			async (resolve) => await resolve('{{ $helpers.double(2) }}', { $helpers: { double } }),
		);

		// Only the legacy engine can call a function that the data holds.
		expect(double).toHaveBeenCalledTimes(isIsolated ? 0 : 1);
		expect(result).toBe(isIsolated ? undefined : 4);
	});

	it('yields undefined when the expression reads a property of a missing value', async () => {
		const result = await Expression.withStandaloneResolver(
			async (resolve) => await resolve('{{ $claims.x.y.z }}', { $claims: {} }),
		);

		expect(result).toBeUndefined();
	});

	describe.runIf(isIsolated)('builtins', () => {
		it.each([
			['String', '{{ String($claims.n) }}', '1'],
			['JSON', '{{ JSON.stringify($claims.g) }}', '["a"]'],
			['Object.keys', '{{ Object.keys($claims).length }}', 2],
			['Array.isArray', '{{ Array.isArray($claims.g) }}', true],
			['parseInt', '{{ parseInt("7") }}', 7],
			['a computed property', '{{ $claims[$key] }}', 1],
		])('resolves %s', async (_, expression, expected) => {
			const result = await Expression.withStandaloneResolver(
				async (resolve) => await resolve(expression, { $claims: { n: 1, g: ['a'] }, $key: 'n' }),
			);

			expect(result).toEqual(expected);
		});
	});

	describe.runIf(isIsolated)('engine failure', () => {
		const rejectsWithEngineError = async (expression: string) => {
			const rejection = Expression.withStandaloneResolver(
				async (resolve) => await resolve(expression),
			);
			await expect(rejection).rejects.toThrow(ExpressionEngineError);
			await expect(rejection).rejects.toMatchObject({ reason: 'evaluation_failed' });
		};

		it('rejects with an engine error when no isolate is available', async () => {
			vi.spyOn(Expression['vmEvaluator']!, 'acquire').mockRejectedValue(new IsolateError('down'));

			await rejectsWithEngineError('{{ 1 }}');
		});

		it.each([
			['the isolate stops', new IsolateError('stopped')],
			['the evaluation reaches the time limit', new TimeoutError('timeout', {})],
			['the evaluation reaches the memory limit', new MemoryLimitError('memory', {})],
			['a host call fails', new HostCallError('host', 'RangeError')],
			['the runtime restarts', new RuntimeRestartingError('restarting')],
		])('rejects with an engine error when %s', async (_, error) => {
			vi.spyOn(Expression['vmEvaluator']!, 'evaluate').mockImplementation(() => {
				throw error;
			});

			await rejectsWithEngineError('{{ 1 }}');
		});

		it('rejects with the error of the expression when the syntax is invalid', async () => {
			const evaluation = Expression.withStandaloneResolver(
				async (resolve) => await resolve('{{ 1 + }}'),
			);

			await expect(evaluation).rejects.toBeInstanceOf(ExpressionError);
		});
	});

	describe.runIf(isIsolated)('isolate', () => {
		const spyOnEvaluator = () => {
			const evaluator = Expression['vmEvaluator']!;
			return {
				acquire: vi.spyOn(evaluator, 'acquire'),
				release: vi.spyOn(evaluator, 'release'),
			};
		};

		it('shares one isolate between the evaluations of one call', async () => {
			const { acquire, release } = spyOnEvaluator();

			const result = await Expression.withStandaloneResolver(
				async (resolve) => await Promise.all([resolve('{{ 1 }}'), resolve('{{ 2 }}')]),
			);

			expect(result).toEqual([1, 2]);
			expect(acquire).toHaveBeenCalledTimes(1);
			expect(release).toHaveBeenCalledTimes(1);
		});

		it('acquires no isolate when nothing is evaluated', async () => {
			const { acquire, release } = spyOnEvaluator();

			await Expression.withStandaloneResolver(async () => await Promise.resolve());

			expect(acquire).not.toHaveBeenCalled();
			expect(release).not.toHaveBeenCalled();
		});

		it('releases the isolate when the callback rejects', async () => {
			const { release } = spyOnEvaluator();

			await expect(
				Expression.withStandaloneResolver(async (resolve) => {
					await resolve('{{ 1 }}');
					throw new Error('boom');
				}),
			).rejects.toThrow('boom');
			expect(release).toHaveBeenCalledTimes(1);
		});

		it('keeps the shared scope that the editor holds', async () => {
			// The editor acquires one shared scope at startup and evaluates
			// synchronously with it, so the resolver must not release it.
			const evaluator = Expression['vmEvaluator']!;
			const sharedCaller = Expression['BROWSER_CALLER'];
			await evaluator.acquire(sharedCaller);
			Expression['useSharedCaller'] = true;
			const { release } = spyOnEvaluator();

			try {
				const result = await Expression.withStandaloneResolver(
					async (resolve) => await resolve('{{ 1 + 1 }}'),
				);

				expect(result).toBe(2);
				expect(release).not.toHaveBeenCalled();
			} finally {
				Expression['useSharedCaller'] = false;
				await evaluator.release(sharedCaller);
			}
		});
	});

	describe.runIf(engine === 'legacy')('engine selected but not started', () => {
		afterEach(() => {
			Expression.setExpressionEngine('legacy');
		});

		it('rejects instead of using the legacy engine', async () => {
			Expression.setExpressionEngine('vm');

			const rejection = Expression.withStandaloneResolver(
				async (resolve) => await resolve('{{ 1 + 1 }}'),
			);
			await expect(rejection).rejects.toThrow(ExpressionEngineError);
			await expect(rejection).rejects.toMatchObject({ reason: 'not_started' });
		});
	});
});
