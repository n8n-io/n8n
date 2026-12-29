import { AsyncLocalStorage } from 'node:async_hooks';

type WorkflowTraceListener = (executionId: string, traceparent: string) => void;

const storage = new AsyncLocalStorage<WorkflowTraceListener>();

/**
 * Tells `listener` about the workflow span of each execution that starts inside `work`. The span
 * starts in the process that starts the execution, also in queue mode. So the caller does not need
 * the execution row, which n8n can delete before the caller reads it.
 */
export function listenToWorkflowTrace<T>(listener: WorkflowTraceListener, work: () => T): T {
	return storage.run(listener, work);
}

export function notifyWorkflowTraceListener(executionId: string, traceparent?: string): void {
	if (traceparent) storage.getStore()?.(executionId, traceparent);
}
