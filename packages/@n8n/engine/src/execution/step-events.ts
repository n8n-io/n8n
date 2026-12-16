import type { GraphNode } from '../graph';
import type { LifecycleEventPublisherFactory } from '../lifecycle-events';
import type { OrchestrationMessage, WorkQueuePublisher } from '../queue';
import type { ExecutionRecord, ExecutionStore } from './execution-store';
import type { StepError } from './execution.types';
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
	};
}

/**
 * Announces a failure that the caller wrote on the step row: `step:settled` on
 * the orchestration queue. Only the caller whose write changed the row calls
 * this. The orchestrator publishes the `step:failed` lifecycle event of a
 * graph step, when it decides that the step does not run again. A spawned step
 * never runs again, so this publishes its `step:failed` event, before the
 * settled event.
 */
export async function announceStepFailed(
	lifecycleEventPublisherFactory: LifecycleEventPublisherFactory,
	orchestrationQueue: WorkQueuePublisher<OrchestrationMessage>,
	execution: ExecutionRecord,
	step: StepRecord,
	node: GraphNode,
	error: StepError,
): Promise<void> {
	if (step.kind === 'spawned') {
		lifecycleEventPublisherFactory
			.create(execution)
			.publish({ type: 'step:failed', ...stepEventFields(step, node), error });
	}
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
