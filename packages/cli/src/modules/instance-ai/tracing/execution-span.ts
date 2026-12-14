import { trace } from '@opentelemetry/api';

/** The names that workflow spans use, so a search for the id finds both. */
const EXECUTION_ID_ATTRIBUTE = 'n8n.execution.id';
const WORKFLOW_ID_ATTRIBUTE = 'n8n.workflow.id';

/**
 * Records a workflow execution that the Assistant started on the active span,
 * usually the tool call that started it. The attribute holds the latest
 * execution. A tool call can start more than one, so an event records each.
 */
export function recordStartedExecution(executionId: string, workflowId: string): void {
	const span = trace.getActiveSpan();
	if (!span?.isRecording()) return;
	const attributes = {
		[EXECUTION_ID_ATTRIBUTE]: executionId,
		[WORKFLOW_ID_ATTRIBUTE]: workflowId,
	};
	span.setAttributes(attributes);
	span.addEvent('workflow execution started', attributes);
}
