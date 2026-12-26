import type { EndedExecution, EngineStores, ExecutionStore } from '@n8n/engine';

/** One finished engine v2 execution, as telemetry counts it. */
export type FinishedExecution = {
	workflowId: string;
	mode: 'production' | 'manual';
	status: 'completed' | 'failed' | 'cancelled';
};

/**
 * Returns stores whose execution store calls `onFinished` for each execution
 * it ends. Only the write that wins the compare-and-set returns a result, so
 * every finished execution reports once. It relies on the `ExecutionStore`
 * contract that only `finishExecution` and `cancelExecution` end an execution.
 *
 * The report must not break the engine: an error from `onFinished` is ignored.
 */
export function emitFinishEvents(
	stores: EngineStores,
	onFinished: (finished: FinishedExecution) => void,
): EngineStores {
	const store = stores.executionStore;

	const report = (ended: EndedExecution | null, status: FinishedExecution['status']) => {
		// A store that does not return the workflow id and the mode is not counted.
		if (!ended?.workflowId || !ended.mode) return;
		try {
			onFinished({ workflowId: ended.workflowId, mode: ended.mode, status });
		} catch {
			// Telemetry must not change the result of the write.
		}
	};

	const finishExecution: ExecutionStore['finishExecution'] = async (id, status) => {
		const result = await store.finishExecution(id, status);
		report(result, status);
		return result;
	};
	const cancelExecution: ExecutionStore['cancelExecution'] = async (id) => {
		const result = await store.cancelExecution(id);
		report(result, 'cancelled');
		return result;
	};
	const executionStore = new Proxy(store, {
		get(target, property) {
			if (property === 'finishExecution') return finishExecution;
			if (property === 'cancelExecution') return cancelExecution;
			const value: unknown = Reflect.get(target, property);
			return typeof value === 'function' ? value.bind(target) : value;
		},
	});

	return { ...stores, executionStore };
}
