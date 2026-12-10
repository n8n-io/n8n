import { isRecord } from '@n8n/utils/is-record';
import { AsyncLocalStorage } from 'node:async_hooks';

import type { LlmCallContext, LlmUsageSink } from './types';

interface LlmUsageState {
	sink: LlmUsageSink | undefined;
	contextStorage: AsyncLocalStorage<LlmCallContext>;
}

// One state for the process. The package has an ES and a CommonJS build, so a process can load
// two copies of this file. `Symbol.for` gives every copy the same key, so they share the sink.
const STATE_KEY = Symbol.for('n8n.ai-utilities.llm-usage');

function isLlmUsageState(value: unknown): value is LlmUsageState {
	return isRecord(value) && value.contextStorage instanceof AsyncLocalStorage;
}

function getState(): LlmUsageState {
	const existing: unknown = Reflect.get(globalThis, STATE_KEY);
	if (isLlmUsageState(existing)) return existing;

	const state: LlmUsageState = { sink: undefined, contextStorage: new AsyncLocalStorage() };
	Reflect.set(globalThis, STATE_KEY, state);
	return state;
}

// Resolved once at load, so reads on the call path are a property access.
const state = getState();

export const callContextStorage = state.contextStorage;

/** Turns capture on (a sink) or off (`undefined`). The host sets it once at startup. */
export function setLlmUsageSink(value: LlmUsageSink | undefined): void {
	state.sink = value;
}

export function getLlmUsageSink(): LlmUsageSink | undefined {
	return state.sink;
}
