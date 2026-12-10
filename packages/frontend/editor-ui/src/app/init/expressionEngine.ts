import type { FrontendSettings } from '@n8n/api-types';
import { Expression } from 'n8n-workflow';

import { loadLegacyExpressionEvaluator } from './legacyExpressionEvaluator';

/**
 * Set up the editor's expression engine from the backend settings payload.
 *
 * The engine is read at runtime rather than baked in at build time, so the same
 * image serves either engine. It is independent of the backend's own
 * `N8N_EXPRESSION_ENGINE`: the editor can evaluate with quickjs while the
 * backend evaluates with vm. `vm` is not an option here — isolated-vm is a
 * native module — so only `quickjs` and `legacy` start an evaluator.
 *
 * For `legacy`, the function evaluator (`@n8n/tournament`) loads on demand
 * through a dynamic import. For `quickjs`, the browser never downloads that
 * chunk.
 *
 * A failure to load the engine leaves `Expression` with `quickjs` selected and
 * no evaluator. Native evaluation still resolves simple previews, and
 * non-native expressions throw `ExpressionEngineError` (`not_started`) instead
 * of falling back to the legacy evaluator.
 */
export async function initializeExpressionEngine(
	engine: FrontendSettings['expressionEngine'] | undefined,
): Promise<void> {
	if (engine === 'legacy') {
		if (Expression.hasLegacyEvaluator()) return;

		// The login hook can call this while the load from the boot still runs.
		legacyEvaluatorLoad ??= loadLegacyExpressionEvaluator().finally(() => {
			legacyEvaluatorLoad = undefined;
		});
		await legacyEvaluatorLoad;
		return;
	}

	if (engine !== 'quickjs') return;

	// Called once when the app boots and again from the login hook, because a
	// boot that could not read the settings cannot see the engine. Loading the
	// bundle twice would be wasted work.
	if (Expression.getActiveImplementation() === 'quickjs') return;

	// The login hook can call this while the start from the boot still runs.
	quickJsEngineStart ??= startQuickJsEngine().finally(() => {
		quickJsEngineStart = undefined;
	});
	await quickJsEngineStart;
}

let legacyEvaluatorLoad: Promise<void> | undefined;
let quickJsEngineStart: Promise<void> | undefined;

async function startQuickJsEngine(): Promise<void> {
	// Record the selected engine before the bundle loads so a failed import does
	// not leave the legacy evaluator in place for non-native expressions.
	Expression.setExpressionEngine('quickjs');
	// Native evaluation needs no engine. Turn it on before the bundle loads so
	// simple previews still work when the import or WASM start fails.
	Expression.setNativeEvaluation(true);

	// The bridge needs the runtime bundle as a string: the browser has no
	// node:fs to read it from disk. Imported here rather than at module scope so
	// the ~470KB asset is only fetched when the engine is enabled. The
	// runtime-bundle.iife.js sub-path is aliased in vite.config.mts to the built
	// file in @n8n/expression-runtime.
	const { default: runtimeBundle } = await import(
		'@n8n/expression-runtime/runtime-bundle.iife.js?raw'
	);

	await Expression.initExpressionEngine({
		engine: 'quickjs',
		bridgeTimeout: 5000,
		bridgeMemoryLimit: 128,
		poolSize: 1,
		maxCodeCacheSize: 1024,
		runtimeBundle,
		// The editor's evaluate() is synchronous, so it needs a caller that already
		// holds a scope. One shared scope covers every Expression the editor builds.
		sharedCaller: true,
		// Defer which caller owns a bridge, not when one is built: the pool seeds
		// `poolSize` bridges in initialize(), so the wasm runtime is up before the
		// first expression. This only lets the synchronous evaluate() path build
		// one itself if the pool is empty by then.
		lazyAcquire: true,
		nativeEvaluation: true,
	});
}
