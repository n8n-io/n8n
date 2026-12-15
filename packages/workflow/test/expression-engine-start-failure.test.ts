import type { ObservabilityProvider } from '@n8n/expression-runtime';
import { EXPRESSION_METRICS } from '@n8n/expression-runtime';
import { Tournament } from '@n8n/tournament';
import { mock } from 'vitest-mock-extended';

import { ExpressionEngineError } from '../src/errors';
import { Expression } from '../src/expression';

describe('Expression.initExpressionEngine', () => {
	beforeEach(async () => {
		await Expression.disposeExpressionEngine();
		Expression.setNativeEvaluation(false);
	});

	afterAll(async () => {
		await Expression.disposeExpressionEngine();
		Expression.setNativeEvaluation(false);
		Expression.setExpressionEngine('legacy');
	});

	it('does not publish an active evaluator or fall back to legacy when the runtime bundle does not load', async () => {
		await expect(
			Expression.initExpressionEngine({
				engine: 'quickjs',
				// The browser reads the bundle from an asset; a policy that blocks
				// WASM, or a bad asset, fails the start the same way.
				runtimeBundle: 'this is not javascript (((',
				poolSize: 1,
				maxCodeCacheSize: 1024,
				bridgeTimeout: 5000,
				bridgeMemoryLimit: 128,
			}),
		).rejects.toThrow();

		// A half-started engine reports the selected engine as active while no
		// bridge is acquired, which blocks a retry.
		expect(Expression.getActiveImplementation()).toBe('legacy');

		let thrown: unknown;
		try {
			new Expression('UTC').resolveSimpleParameterValue('={{ (() => 1)() }}', {
				$json: {},
				$thisRunIndex: 0,
				$thisItemIndex: 0,
			} as never);
		} catch (error) {
			thrown = error;
		}

		expect(thrown).toBeInstanceOf(ExpressionEngineError);
		expect(thrown).toMatchObject({ reason: 'not_started' });
	});

	it('keeps native evaluation on when the engine fails to start', async () => {
		const observability = mock<ObservabilityProvider>({
			metrics: { counter: vi.fn(), gauge: vi.fn(), histogram: vi.fn() },
		});

		await expect(
			Expression.initExpressionEngine({
				engine: 'quickjs',
				runtimeBundle: 'this is not javascript (((',
				poolSize: 1,
				maxCodeCacheSize: 1024,
				bridgeTimeout: 5000,
				bridgeMemoryLimit: 128,
				nativeEvaluation: true,
				observability,
			}),
		).rejects.toThrow();

		vi.mocked(observability.metrics.counter).mockClear();

		expect(Expression.getActiveImplementation()).toBe('legacy');
		expect(
			new Expression('UTC').resolveSimpleParameterValue('={{ $json.email }}', {
				$json: { email: 'alice@example.com' },
				$thisRunIndex: 0,
				$thisItemIndex: 0,
			} as never),
		).toBe('alice@example.com');
		expect(observability.metrics.counter).toHaveBeenCalledExactlyOnceWith(
			EXPRESSION_METRICS.nativeEvaluations.name,
			1,
			{ result: 'handled', reason: 'none' },
		);
	});

	it('fails loudly when an engine is recorded but never started', async () => {
		await Expression.disposeExpressionEngine();
		// What base-command does for a command that should never evaluate an
		// expression: record the engine without starting one, so an unexpected
		// evaluation is reported instead of silently served by `new Function`.
		Expression.setExpressionEngine('quickjs');

		let thrown: unknown;
		try {
			new Expression('UTC').resolveSimpleParameterValue('={{ 1 + 1 }}', {
				$json: {},
				$thisRunIndex: 0,
				$thisItemIndex: 0,
			} as never);
		} catch (error) {
			thrown = error;
		}

		expect(thrown).toBeInstanceOf(ExpressionEngineError);
		expect(thrown).toMatchObject({
			message: expect.stringContaining('has not been initialized'),
			reason: 'not_started',
		});

		Expression.setExpressionEngine('legacy');
	});

	it('throws ExpressionEngineError when native declines an expression and the engine did not start', async () => {
		await Expression.disposeExpressionEngine();
		Expression.setExpressionEngine('quickjs');
		Expression.setNativeEvaluation(true);

		let thrown: unknown;
		try {
			new Expression('UTC').resolveSimpleParameterValue('={{ (() => 1)() }}', {
				$json: {},
				$thisRunIndex: 0,
				$thisItemIndex: 0,
			} as never);
		} catch (error) {
			thrown = error;
		}

		expect(thrown).toBeInstanceOf(ExpressionEngineError);
		expect(thrown).toMatchObject({ reason: 'not_started' });

		Expression.setExpressionEngine('legacy');
	});

	describe('on frontend (IS_FRONTEND)', () => {
		async function loadFrontendExpression() {
			vi.resetModules();
			vi.doMock('../src/runtime-environment', () => ({ IS_FRONTEND: true }));
			const [
				{ Expression: FrontendExpression },
				{ ExpressionEngineError: FrontendEngineError },
				evaluatorProxy,
			] = await Promise.all([
				import('../src/expression'),
				import('../src/errors'),
				import('../src/expression-evaluator-proxy'),
			]);
			return { FrontendExpression, FrontendEngineError, evaluatorProxy };
		}

		afterEach(() => {
			vi.restoreAllMocks();
			vi.doUnmock('../src/runtime-environment');
			vi.resetModules();
		});

		it('throws ExpressionEngineError instead of falling back to legacy when quickjs fails to start', async () => {
			const { FrontendExpression, FrontendEngineError, evaluatorProxy } =
				await loadFrontendExpression();
			const legacySpy = vi.spyOn(evaluatorProxy, 'evaluateExpression');

			await expect(
				FrontendExpression.initExpressionEngine({
					engine: 'quickjs',
					runtimeBundle: 'this is not javascript (((',
					poolSize: 1,
					maxCodeCacheSize: 1024,
					bridgeTimeout: 5000,
					bridgeMemoryLimit: 128,
					nativeEvaluation: true,
				}),
			).rejects.toThrow();

			expect(
				new FrontendExpression('UTC').resolveSimpleParameterValue('={{ $json.email }}', {
					$json: { email: 'alice@example.com' },
					$thisRunIndex: 0,
					$thisItemIndex: 0,
				} as never),
			).toBe('alice@example.com');

			let thrown: unknown;
			try {
				new FrontendExpression('UTC').resolveSimpleParameterValue('={{ (() => 1)() }}', {
					$json: {},
					$thisRunIndex: 0,
					$thisItemIndex: 0,
				} as never);
			} catch (error) {
				thrown = error;
			}

			expect(thrown).toBeInstanceOf(FrontendEngineError);
			expect(thrown).toMatchObject({ reason: 'not_started' });
			expect(legacySpy).not.toHaveBeenCalled();
		});

		it('rejects in withStandaloneResolver instead of falling back to legacy when quickjs did not start', async () => {
			const { FrontendExpression, FrontendEngineError, evaluatorProxy } =
				await loadFrontendExpression();
			const legacySpy = vi.spyOn(evaluatorProxy, 'evaluateExpression');
			FrontendExpression.setExpressionEngine('quickjs');

			let thrown: unknown;
			try {
				await FrontendExpression.withStandaloneResolver(
					async (resolve) => await resolve('{{ 1 + 1 }}'),
				);
			} catch (error) {
				thrown = error;
			}

			expect(thrown).toBeInstanceOf(FrontendEngineError);
			expect(thrown).toMatchObject({ reason: 'not_started' });
			expect(legacySpy).not.toHaveBeenCalled();
		});

		it('evaluates through the legacy engine when legacy is selected on frontend', async () => {
			const { FrontendExpression } = await loadFrontendExpression();
			FrontendExpression.setExpressionEngine('legacy');

			expect(
				new FrontendExpression('UTC').resolveSimpleParameterValue('={{ (() => 1 + 2)() }}', {
					$json: {},
					$thisRunIndex: 0,
					$thisItemIndex: 0,
				} as never),
			).toBe(3);

			await expect(
				FrontendExpression.withStandaloneResolver(async (resolve) => await resolve('{{ 1 + 2 }}')),
			).resolves.toBe(3);
		});
	});
});

describe('Expression.registerLegacyEvaluator', () => {
	afterEach(() => {
		Expression.registerLegacyEvaluator(Tournament);
	});

	it('evaluates with the registered class', () => {
		class FixedResultTournament extends Tournament {
			override execute() {
				return 'result of the registered class';
			}
		}

		Expression.registerLegacyEvaluator(FixedResultTournament);

		expect(Expression.resolveWithoutWorkflow('{{ 1 + 2 }}')).toBe('result of the registered class');
	});
});

describe('Expression without a registered legacy evaluator', () => {
	// The setup file registered the evaluator, so these tests need fresh modules.
	// The setup file also mocks the proxy module, and a mock keeps its first copy
	// across `vi.resetModules()`. That copy holds the registered evaluator.
	async function loadUnregisteredExpression() {
		vi.doUnmock('../src/expression-evaluator-proxy');
		vi.resetModules();
		const [{ Expression: UnregisteredExpression }, { ExpressionEngineError: EngineError }] =
			await Promise.all([import('../src/expression'), import('../src/errors')]);
		return { UnregisteredExpression, EngineError };
	}

	const NOT_REGISTERED = {
		reason: 'not_started',
		message:
			'The legacy expression evaluator is not registered. Call Expression.registerLegacyEvaluator() during application startup.',
	};

	afterEach(() => {
		vi.resetModules();
	});

	it('throws from a parameter evaluation and starts no shadow run', async () => {
		const { UnregisteredExpression, EngineError } = await loadUnregisteredExpression();
		const beforeLegacy = vi.fn();
		UnregisteredExpression.setShadowRunner({ beforeLegacy });

		let thrown: unknown;
		try {
			new UnregisteredExpression('UTC').resolveSimpleParameterValue('={{ (() => 1 + 2)() }}', {
				$json: {},
				$thisRunIndex: 0,
				$thisItemIndex: 0,
			} as never);
		} catch (error) {
			thrown = error;
		}

		expect(thrown).toBeInstanceOf(EngineError);
		expect(thrown).toMatchObject(NOT_REGISTERED);
		expect(beforeLegacy).not.toHaveBeenCalled();
	});

	it('throws from resolveWithoutWorkflow', async () => {
		const { UnregisteredExpression, EngineError } = await loadUnregisteredExpression();

		let thrown: unknown;
		try {
			UnregisteredExpression.resolveWithoutWorkflow('{{ 1 + 2 }}');
		} catch (error) {
			thrown = error;
		}

		expect(thrown).toBeInstanceOf(EngineError);
		expect(thrown).toMatchObject(NOT_REGISTERED);
	});

	it('rejects in withStandaloneResolver', async () => {
		const { UnregisteredExpression, EngineError } = await loadUnregisteredExpression();

		let thrown: unknown;
		try {
			await UnregisteredExpression.withStandaloneResolver(
				async (resolve) => await resolve('{{ 1 + 2 }}'),
			);
		} catch (error) {
			thrown = error;
		}

		expect(thrown).toBeInstanceOf(EngineError);
		expect(thrown).toMatchObject(NOT_REGISTERED);
	});
});

describe('Expression.disposeExpressionEngine', () => {
	afterAll(async () => {
		await Expression.disposeExpressionEngine();
	});

	it('clears the shared browser caller, so a later start is not stuck on it', async () => {
		const { createRequire } = await import('node:module');
		const { readFile } = await import('node:fs/promises');
		const require = createRequire(import.meta.url);
		const runtimeBundle = await readFile(
			require.resolve('@n8n/expression-runtime/runtime-bundle.iife.js'),
			'utf8',
		);
		const options = {
			engine: 'quickjs' as const,
			poolSize: 1,
			maxCodeCacheSize: 1024,
			bridgeTimeout: 5000,
			bridgeMemoryLimit: 128,
		};

		await Expression.disposeExpressionEngine();
		// The browser shape: a pre-loaded bundle, one shared scope, and the runtime
		// built on first use.
		await Expression.initExpressionEngine({
			...options,
			runtimeBundle,
			sharedCaller: true,
			lazyAcquire: true,
		});
		expect(Expression.getActiveImplementation()).toBe('quickjs');

		// The editor never calls acquireIsolate(): it evaluates straight away on a
		// fresh Expression. Without the shared scope this throws "No bridge
		// acquired for this context".
		expect(
			new Expression('UTC').resolveSimpleParameterValue('={{ 1 + 1 }}', {
				$json: {},
				$thisRunIndex: 0,
				$thisItemIndex: 0,
			} as never),
		).toBe(2);

		await Expression.disposeExpressionEngine();

		// The node shape: per-caller isolates. A leftover shared-caller flag would
		// send evaluation to a caller that never acquired a bridge.
		await Expression.initExpressionEngine(options);
		const expression = new Expression('UTC');
		await expression.acquireIsolate();

		expect(
			expression.resolveSimpleParameterValue('={{ 1 + 1 }}', {
				$json: {},
				$thisRunIndex: 0,
				$thisItemIndex: 0,
			} as never),
		).toBe(2);
	});
});
