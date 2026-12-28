import { AsyncLocalStorage } from 'node:async_hooks';

export interface ErrorTrace {
	traceId: string;
	spanId: string;
	/** Runs for each error that gets this trace, so that the owner can keep the trace. */
	onError?: () => void;
}

const storage = new AsyncLocalStorage<ErrorTrace>();

/**
 * Links each error that `ErrorReporter` reports inside `work` to this trace. It does not use the
 * active span, because an active span would become the parent of the spans of the customer.
 */
export function runWithErrorTrace<T>(errorTrace: ErrorTrace, work: () => T): T {
	return storage.run(errorTrace, work);
}

export function getErrorTrace(): ErrorTrace | undefined {
	return storage.getStore();
}
