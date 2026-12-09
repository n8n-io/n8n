import { isRecord } from '@n8n/utils/is-record';

import { UnexpectedError, type JsonValue } from '../common';
import { createNodeLabeler } from '../graph';
import type { LifecycleEventPublisherFactory } from '../lifecycle-events';
import type { RoundRecordedEvent, StepMessage, WorkQueuePublisher } from '../queue';
import type { ExecutionRecord, ExecutionStore } from './execution-store';
import { isLiveExecutionStatus } from './execution.types';
import { loadStepAndExecution } from './load-step-and-execution';
import { refreshLiveStatusAndAnnounceWait } from './step-events';
import type { StepRecord, StepStore } from './step-store';
import { validateStepContext } from './validate-step-context';

/**
 * Handles the `round:recorded` orchestration event: creates one spawned step
 * for each action of the round that the step waits on, and announces each new
 * step with `step:ready`. The orchestrator creates the spawned steps, as it
 * creates graph steps, so no step lands in an execution that has ended.
 *
 * Safe to repeat. A spawned step is unique per declaring step, round and
 * position, so a second run creates and announces nothing.
 *
 * The engine does not check the target node of an action. A spawned step whose
 * node is not in the graph stays `running` when the step worker claims it. The
 * running-step repair cannot resolve it yet, because it also needs the node in
 * the graph. CET-1299 adds the repair of such a step.
 */
export class RoundRecordedHandler {
	constructor(
		private readonly executionStore: ExecutionStore,
		private readonly stepStore: StepStore,
		private readonly stepQueue: WorkQueuePublisher<StepMessage>,
		private readonly lifecycleEventPublisherFactory: LifecycleEventPublisherFactory,
	) {}

	async handle(event: RoundRecordedEvent): Promise<void> {
		const loaded = await loadStepAndExecution(this.executionStore, this.stepStore, event);
		if (!loaded) return;
		const { step, execution } = loaded;
		validateStepContext(step, execution);

		if (!isLiveExecutionStatus(execution.status)) return;

		// A step that no longer waits on a round was woken, failed or cancelled.
		// Its round has nothing left to spawn.
		const wait = step.status === 'waiting' ? step.waitDeclaration : null;
		if (!wait || !('round' in wait)) return;

		await this.createSpawnedSteps(execution, step, wait.round);

		// The round write set the step `waiting`, and the new steps are `queued`.
		// Until this refresh, the execution can read `waiting`.
		await refreshLiveStatusAndAnnounceWait(
			this.executionStore,
			this.lifecycleEventPublisherFactory,
			execution,
		);
	}

	private async createSpawnedSteps(
		execution: ExecutionRecord,
		step: StepRecord,
		round: number,
	): Promise<void> {
		const record = await this.stepStore.loadRound(step.id, round);
		if (!record) {
			const nodeLabel = createNodeLabeler(execution.graph)(step.nodeId);
			throw new UnexpectedError(
				`step ${step.id} of node ${nodeLabel} waits on round ${round}, which does not exist`,
			);
		}

		const created = await this.stepStore.createSpawnedSteps({
			executionId: execution.id,
			declaringStepId: step.id,
			iteration: step.iteration,
			round,
			nodeIds: record.actions.map((action, position) =>
				actionTarget(execution, step, round, position, action),
			),
		});

		// Published only after the rows exist, so a consumer can always load them.
		// If we crash before this, the reconciler announces the queued steps.
		for (const { id } of created) {
			await this.stepQueue.publish({ type: 'step:ready', executionId: execution.id, stepId: id });
		}
	}
}

/**
 * The target node of an action. The round row is a write from outside the type
 * system, so its shape is checked here. Whether the graph has the node is not.
 */
function actionTarget(
	execution: ExecutionRecord,
	step: StepRecord,
	round: number,
	position: number,
	action: JsonValue,
): string {
	if (isRecord(action) && typeof action.nodeId === 'string' && action.nodeId !== '') {
		return action.nodeId;
	}
	const nodeLabel = createNodeLabeler(execution.graph)(step.nodeId);
	throw new UnexpectedError(
		`step ${step.id} of node ${nodeLabel} declared action ${position} of round ${round} without a target node`,
	);
}
