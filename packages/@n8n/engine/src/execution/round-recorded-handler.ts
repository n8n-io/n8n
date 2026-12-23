import { isRecord } from '@n8n/utils/is-record';

import type { JsonValue } from '../common';
import { labelNode } from '../graph';
import type { LifecycleEventPublisherFactory } from '../lifecycle-events';
import type {
	OrchestrationMessage,
	RoundRecordedEvent,
	StepMessage,
	WorkQueuePublisher,
} from '../queue';
import type { ExecutionRecord, ExecutionStore } from './execution-store';
import { isLiveExecutionStatus, stepKeyId, type StepSlots } from './execution.types';
import { loadStepAndExecution } from './load-step-and-execution';
import { missingRoundError, resumeDeclaringStep, waitedRound } from './round-resume';
import { refreshLiveStatusAndAnnounceWait } from './step-events';
import { StepInvariantError } from './step-invariant.error';
import type { NewSpawnedStep, StepRecord, StepStore } from './step-store';
import { validateStepContext } from './validate-step-context';

/**
 * Starts the round that a declaring step waits on, on the `round:recorded`
 * orchestration event.
 *
 * Creates one spawned step for each action of the round, and announces each
 * new step with `step:ready`. The orchestrator creates the spawned steps, as it
 * creates graph steps, so no step lands in an execution that has ended. A step
 * of a seeded node does not run: as a seeded graph step, it is created
 * `completed` with the seeded outputs and announced with `step:settled`. The
 * last spawned step to settle wakes the declaring step, see
 * `resumeAfterSettledRound`. A round without actions has no such step, so the
 * handler wakes the declaring step itself.
 *
 * Until the spawned steps exist, the step keeps the `stale_after` time that
 * `recordRound` gave it, and reconciliation publishes `round:recorded` again.
 *
 * Safe to repeat. A spawned step is unique per declaring step, round and
 * position, and the wake is a compare-and-set. So a repeated run creates or
 * announces no step a second time.
 *
 * An action whose target node is not in the graph makes the handler throw
 * before it creates any step. TODO(CET-316): until internal consistency
 * errors are handled, reconciliation publishes `round:recorded` again for
 * such a round at each sweep, so the round stays in an endless loop.
 */
export class RoundRecordedHandler {
	constructor(
		private readonly executionStore: ExecutionStore,
		private readonly stepStore: StepStore,
		private readonly stepQueue: WorkQueuePublisher<StepMessage>,
		private readonly orchestrationQueue: WorkQueuePublisher<OrchestrationMessage>,
		private readonly lifecycleEventPublisherFactory: LifecycleEventPublisherFactory,
	) {}

	async handle(event: RoundRecordedEvent): Promise<void> {
		const loaded = await loadStepAndExecution(this.executionStore, this.stepStore, event);
		if (!loaded) return;
		const { step, execution } = loaded;
		validateStepContext(step, execution);

		if (!isLiveExecutionStatus(execution.status)) return;

		// A repeated event can find the step already woken, failed or cancelled, or
		// waiting on a later round, which it then starts.
		const round = waitedRound(step);
		const queuedAny = round === null || (await this.startRound(execution, step, round));

		// Between the round write and this event, another refresh can find only
		// waiting steps and set the execution `waiting`. The new spawned steps, or
		// the woken step, are `queued`, so this refresh sets it back to `running`.
		// A repeated event refreshes too, because an earlier attempt can stop
		// after the wake and before its refresh.
		//
		// If all spawned steps are seeded, they are `completed` and nothing is
		// `queued`. Then this refresh would set the execution `waiting` for a short
		// time. The `step:settled` handler wakes the declaring step and refreshes.
		if (!queuedAny) return;
		await refreshLiveStatusAndAnnounceWait(
			this.executionStore,
			this.lifecycleEventPublisherFactory,
			execution,
		);
	}

	private async startRound(
		execution: ExecutionRecord,
		step: StepRecord,
		round: number,
	): Promise<boolean> {
		const record = await this.stepStore.loadRound(step.id, round);
		if (!record) throw missingRoundError(execution, step, round);

		if (record.actions.length > 0) {
			return await this.createSpawnedSteps(execution, step, round, record.actions);
		}
		// No spawned step will settle and wake the step, so wake it here.
		const { stepStore, stepQueue } = this;
		await resumeDeclaringStep({ stepStore, stepQueue }, execution, step, round);
		return true;
	}

	private async createSpawnedSteps(
		execution: ExecutionRecord,
		step: StepRecord,
		round: number,
		actions: JsonValue[],
	): Promise<boolean> {
		const graphNodeIds = new Set(execution.graph.nodes.map((node) => node.id));
		const nodeIds = actions.map((action, position) =>
			actionTarget(execution, graphNodeIds, step, round, position, action),
		);
		const seededOutputs = await this.loadSeededOutputs(execution, step, nodeIds);
		const steps = nodeIds.map((nodeId): NewSpawnedStep => {
			const outputs = seededOutputs.get(nodeId);
			if (outputs) return { nodeId, status: 'completed', outputs };
			return { nodeId, status: 'queued' };
		});
		// A repeated event creates no step: the store skips the steps that exist.
		const created = await this.stepStore.createSpawnedSteps({
			executionId: execution.id,
			declaringStepId: step.id,
			iteration: step.iteration,
			round,
			steps,
		});

		// Published only after the rows exist, so a consumer can always load them.
		// If we crash before this, the reconciler announces the steps.
		for (const { id: stepId, position } of created) {
			const message = { executionId: execution.id, stepId };
			if (steps[position].status === 'queued') {
				await this.stepQueue.publish({ type: 'step:ready', ...message });
			} else {
				await this.orchestrationQueue.publish({ type: 'step:settled', ...message });
			}
		}
		await this.stepStore.acknowledgeStartedRound(step.id, round);
		return steps.some(({ status }) => status === 'queued');
	}

	/**
	 * The seeded outputs of the seeded target nodes, by node id. A seed is keyed by
	 * node and pass, but a spawned step takes the iteration of its declaring step,
	 * so every spawned step of a seeded node gets the pass at iteration 0.
	 */
	private async loadSeededOutputs(
		execution: ExecutionRecord,
		step: StepRecord,
		nodeIds: string[],
	): Promise<Map<string, StepSlots>> {
		const seededNodeIds = [...new Set(nodeIds)].filter((nodeId) =>
			execution.graph.seeded.includes(nodeId),
		);
		if (seededNodeIds.length === 0) return new Map();

		const keys = seededNodeIds.map((nodeId) => ({ nodeId, iteration: 0 }));
		const seeded = await this.executionStore.loadSeededOutputs(execution.id, keys);
		return new Map(
			keys.map((key) => {
				const outputs = seeded.get(stepKeyId(key));
				if (!outputs) {
					throw new StepInvariantError(
						execution,
						step,
						`declared an action on seeded node ${labelNode(execution.graph, key.nodeId)}, which has no seeded outputs at iteration 0`,
					);
				}
				return [key.nodeId, outputs];
			}),
		);
	}
}

/**
 * The target node of an action. The round row is a write from outside the type
 * system, so its shape is checked here.
 */
function actionTarget(
	execution: ExecutionRecord,
	graphNodeIds: ReadonlySet<string>,
	step: StepRecord,
	round: number,
	position: number,
	action: JsonValue,
): string {
	const nodeId = isRecord(action) && typeof action.nodeId === 'string' ? action.nodeId : '';
	if (nodeId !== '' && graphNodeIds.has(nodeId)) return nodeId;

	const declared = `declared action ${position} of round ${round}`;
	if (nodeId === '') {
		throw new StepInvariantError(execution, step, `${declared} without a target node`);
	}
	throw new StepInvariantError(
		execution,
		step,
		`${declared} with target node ${labelNode(execution.graph, nodeId)}, which is not in the graph`,
	);
}
