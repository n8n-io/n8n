import type { GraphNode } from '../graph';
import type { LifecycleEventPublisherFactory } from '../lifecycle-events';
import type { OrchestrationMessage, WorkQueuePublisher } from '../queue';
import type { ExecutionRecord, ExecutionStore } from './execution-store';
import type { StepRecord } from './step-store';

/** The identifiers every step event carries. */
export function stepEventFields(step: StepRecord, node: GraphNode) {
	return {
		executionId: step.executionId,
		stepId: step.id,
		nodeId: step.nodeId,
		nodeName: node.name,
		iteration: step.iteration,
		at: new Date().toISOString(),
		...(step.kind === 'spawned'
			? { spawnedBy: { stepId: step.declaringStepId, round: step.round } }
			: {}),
	};
}

/**
 * Announces a failure that the caller wrote on the step row: `step:settled` on
 * the orchestration queue. Only the caller whose write changed the row calls
 * this. The orchestrator publishes the `step:failed` lifecycle event when it
 * handles the settled event.
 */
export async function announceStepFailed(
	orchestrationQueue: WorkQueuePublisher<OrchestrationMessage>,
	execution: ExecutionRecord,
	step: StepRecord,
): Promise<void> {
	await orchestrationQueue.publish({
		type: 'step:settled',
		executionId: execution.id,
		stepId: step.id,
	});
}

export async function refreshLiveStatusAndAnnounceWait(
	executionStore: ExecutionStore,
	lifecycleEventPublisherFactory: LifecycleEventPublisherFactory,
	execution: ExecutionRecord,
): Promise<void> {
	const wait = await executionStore.refreshLiveStatus(execution.id);
	if (!wait) return;

	lifecycleEventPublisherFactory.create(execution).publish({
		type: 'execution:waiting',
		executionId: execution.id,
		workflowId: execution.workflowId,
		at: wait.at.toISOString(),
		awaitsRequest: wait.awaitsRequest,
		...(wait.lastDeadline ? { lastDeadline: wait.lastDeadline.toISOString() } : {}),
	});
}
