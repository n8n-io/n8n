import { callContextStorage, getModelUsageSink } from './state';
import type { ModelCallContext } from './types';

/** The context of the current scope, or `undefined` outside a scope. */
export function getModelCallContext(): ModelCallContext | undefined {
	return callContextStorage.getStore();
}

/** Runs `fn` in a scope: every model call reported inside it gets `context`. */
export function runWithModelCallContext<T>(context: ModelCallContext, fn: () => T): T {
	// Without a sink nothing is reported, so the scope would only cost time.
	if (!getModelUsageSink()) return fn();
	// A copy, so enrichModelCallContext never changes the caller's object.
	return callContextStorage.run({ ...context }, fn);
}

/** Adds fields to the current scope, for example a project that is loaded after the run starts. */
export function enrichModelCallContext(fields: Partial<ModelCallContext>): void {
	const context = callContextStorage.getStore();
	if (context) Object.assign(context, fields);
}
