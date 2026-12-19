import type { EventService } from '@n8n/backend-services';
import type { EndedExecution, EngineStores, ExecutionStore } from '@n8n/engine';

type FinishStatus = 'completed' | 'failed' | 'cancelled';

/**
 * Returns stores whose execution store emits `engine-v2-execution-finished`
 * for each execution it ends. Only the write that wins the compare-and-set
 * returns a result, so every finished execution emits once. It relies on the
 * `ExecutionStore` contract that only `finishExecution` and `cancelExecution`
 * end an execution.
 *
 * The emit must not break the engine: an error from a listener is ignored.
 */
export function emitFinishEvents(stores: EngineStores, eventService: EventService): EngineStores {
	const store = stores.executionStore;

	const emit = (ended: EndedExecution | null, status: FinishStatus) => {
		if (!ended) return;
		try {
			eventService.emit('engine-v2-execution-finished', {
				workflowId: ended.workflowId,
				mode: ended.mode,
				status,
			});
		} catch {
			// Telemetry must not change the result of the write.
		}
	};

	const finishExecution: ExecutionStore['finishExecution'] = async (id, status) => {
		const result = await store.finishExecution(id, status);
		emit(result, status);
		return result;
	};
	const cancelExecution: ExecutionStore['cancelExecution'] = async (id) => {
		const result = await store.cancelExecution(id);
		emit(result, 'cancelled');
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
