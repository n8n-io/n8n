import { isRecord } from '@n8n/utils/is-record';
import { AsyncLocalStorage } from 'node:async_hooks';

import type { ModelCallContext, ModelUsageSink } from './types';

interface ModelUsageState {
	sink: ModelUsageSink | undefined;
	contextStorage: AsyncLocalStorage<ModelCallContext>;
}

// One state for the process. The package has an ES and a CommonJS build, so a process can load
// two copies of this file. `Symbol.for` gives every copy the same key, so they share the sink.
const STATE_KEY = Symbol.for('n8n.ai-utilities.model-usage');

function isModelUsageState(value: unknown): value is ModelUsageState {
	return isRecord(value) && value.contextStorage instanceof AsyncLocalStorage;
}

function getState(): ModelUsageState {
	const existing: unknown = Reflect.get(globalThis, STATE_KEY);
	if (isModelUsageState(existing)) return existing;

	const state: ModelUsageState = { sink: undefined, contextStorage: new AsyncLocalStorage() };
	Reflect.set(globalThis, STATE_KEY, state);
	return state;
}

// Resolved once at load, so reads on the call path are a property access.
const state = getState();

export const callContextStorage = state.contextStorage;

/** Turns capture on (a sink) or off (`undefined`). The host sets it once at startup. */
export function setModelUsageSink(value: ModelUsageSink | undefined): void {
	state.sink = value;
}

export function getModelUsageSink(): ModelUsageSink | undefined {
	return state.sink;
}
