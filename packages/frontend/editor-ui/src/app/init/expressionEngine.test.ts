import { Expression } from 'n8n-workflow';
import { initializeExpressionEngine } from '@/app/init/expressionEngine';
import { loadLegacyExpressionEvaluator } from '@/app/init/legacyExpressionEvaluator';

const { expressionMock, loadLegacyMock } = vi.hoisted(() => ({
	expressionMock: {
		initExpressionEngine: vi.fn(),
		getActiveImplementation: vi.fn(() => 'legacy'),
		hasLegacyEvaluator: vi.fn(() => false),
		setExpressionEngine: vi.fn(),
		setNativeEvaluation: vi.fn(),
	},
	loadLegacyMock: vi.fn(),
}));

vi.mock('n8n-workflow', () => ({
	Expression: expressionMock,
}));

vi.mock('@/app/init/legacyExpressionEvaluator', () => ({
	loadLegacyExpressionEvaluator: loadLegacyMock,
}));

vi.mock('@n8n/expression-runtime/runtime-bundle.iife.js?raw', () => ({
	default: '/* runtime bundle */',
}));

describe('initializeExpressionEngine', () => {
	beforeEach(() => {
		vi.mocked(Expression.initExpressionEngine).mockClear();
		vi.mocked(Expression.setExpressionEngine).mockClear();
		vi.mocked(Expression.setNativeEvaluation).mockClear();
		vi.mocked(Expression.getActiveImplementation).mockReturnValue('legacy');
		vi.mocked(Expression.hasLegacyEvaluator).mockReturnValue(false);
		vi.mocked(loadLegacyExpressionEvaluator).mockClear();
		vi.mocked(loadLegacyExpressionEvaluator).mockResolvedValue(undefined);
	});

	it('starts the quickjs engine with the runtime bundle without loading the legacy evaluator', async () => {
		await initializeExpressionEngine('quickjs');

		expect(Expression.setExpressionEngine).toHaveBeenCalledWith('quickjs');
		expect(Expression.initExpressionEngine).toHaveBeenCalledWith(
			expect.objectContaining({
				engine: 'quickjs',
				runtimeBundle: '/* runtime bundle */',
				sharedCaller: true,
				lazyAcquire: true,
				nativeEvaluation: true,
			}),
		);
		expect(loadLegacyExpressionEvaluator).not.toHaveBeenCalled();
	});

	it('loads and registers the legacy evaluator when the setting selects legacy', async () => {
		await initializeExpressionEngine('legacy');

		expect(loadLegacyExpressionEvaluator).toHaveBeenCalledTimes(1);
		expect(Expression.initExpressionEngine).not.toHaveBeenCalled();
		expect(Expression.setExpressionEngine).not.toHaveBeenCalled();
		expect(Expression.setNativeEvaluation).not.toHaveBeenCalled();
	});

	it('does not reload the legacy evaluator when it is already registered', async () => {
		vi.mocked(Expression.hasLegacyEvaluator).mockReturnValue(true);

		await initializeExpressionEngine('legacy');

		expect(loadLegacyExpressionEvaluator).not.toHaveBeenCalled();
	});

	it('loads the legacy evaluator once when a second call comes while the first one runs', async () => {
		let finishLoad: () => void = () => {};
		vi.mocked(loadLegacyExpressionEvaluator).mockImplementationOnce(
			async () =>
				await new Promise<void>((resolve) => {
					finishLoad = resolve;
				}),
		);

		const first = initializeExpressionEngine('legacy');
		const second = initializeExpressionEngine('legacy');
		await vi.waitFor(() => expect(loadLegacyExpressionEvaluator).toHaveBeenCalled());
		finishLoad();
		await Promise.all([first, second]);

		expect(loadLegacyExpressionEvaluator).toHaveBeenCalledTimes(1);
	});

	it('loads the legacy evaluator again after a failed load', async () => {
		vi.mocked(loadLegacyExpressionEvaluator).mockRejectedValueOnce(new Error('chunk failed'));
		await expect(initializeExpressionEngine('legacy')).rejects.toThrow('chunk failed');

		await initializeExpressionEngine('legacy');

		expect(loadLegacyExpressionEvaluator).toHaveBeenCalledTimes(2);
	});

	// initializeCore and the login hook both call this on an authenticated boot.
	it('does not reload the engine when quickjs already runs', async () => {
		vi.mocked(Expression.getActiveImplementation).mockReturnValue('quickjs');

		await initializeExpressionEngine('quickjs');

		expect(Expression.initExpressionEngine).not.toHaveBeenCalled();
		expect(loadLegacyExpressionEvaluator).not.toHaveBeenCalled();
	});

	it('starts the engine once when a second call comes while the first one runs', async () => {
		let finishStart: () => void = () => {};
		vi.mocked(Expression.initExpressionEngine).mockImplementationOnce(
			async () =>
				await new Promise<void>((resolve) => {
					finishStart = resolve;
				}),
		);

		const first = initializeExpressionEngine('quickjs');
		const second = initializeExpressionEngine('quickjs');
		await vi.waitFor(() => expect(Expression.initExpressionEngine).toHaveBeenCalled());
		finishStart();
		await Promise.all([first, second]);

		expect(Expression.initExpressionEngine).toHaveBeenCalledTimes(1);
	});

	it('starts the engine again after a failed start', async () => {
		vi.mocked(Expression.initExpressionEngine).mockRejectedValueOnce(new Error('no wasm'));
		await expect(initializeExpressionEngine('quickjs')).rejects.toThrow('no wasm');

		await initializeExpressionEngine('quickjs');

		expect(Expression.initExpressionEngine).toHaveBeenCalledTimes(2);
	});

	// An instance whose boot settings request failed sends no engine yet.
	// Neither evaluator loads until the settings provide one.
	it('loads neither evaluator when the setting is absent', async () => {
		await initializeExpressionEngine(undefined);

		expect(Expression.initExpressionEngine).not.toHaveBeenCalled();
		expect(Expression.setExpressionEngine).not.toHaveBeenCalled();
		expect(Expression.setNativeEvaluation).not.toHaveBeenCalled();
		expect(loadLegacyExpressionEvaluator).not.toHaveBeenCalled();
	});

	it('records quickjs and turns on native evaluation even when the runtime bundle import fails', async () => {
		vi.resetModules();
		vi.doMock('@n8n/expression-runtime/runtime-bundle.iife.js?raw', () => {
			throw new Error('bundle failed to load');
		});

		try {
			const { initializeExpressionEngine: freshInitialize } = await import(
				'@/app/init/expressionEngine'
			);
			await expect(freshInitialize('quickjs')).rejects.toThrow();

			expect(Expression.setExpressionEngine).toHaveBeenCalledWith('quickjs');
			expect(Expression.setNativeEvaluation).toHaveBeenCalledWith(true);
			expect(Expression.initExpressionEngine).not.toHaveBeenCalled();
			expect(loadLegacyExpressionEvaluator).not.toHaveBeenCalled();
		} finally {
			vi.doMock('@n8n/expression-runtime/runtime-bundle.iife.js?raw', () => ({
				default: '/* runtime bundle */',
			}));
			vi.resetModules();
		}
	});
});
