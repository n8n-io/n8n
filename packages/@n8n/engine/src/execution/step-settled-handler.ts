import { UnexpectedError } from '../common';
import {
	deriveLoops,
	getSuccessorNodeIds,
	getTriggerReachableNodeIds,
	type GraphNode,
} from '../graph';
import type { LifecycleEventPublisherFactory } from '../lifecycle-events';
import type { EngineLogger } from '../logging';
import type { ExecutionResponseSender } from '../response-channel';
import type {
	OrchestrationMessage,
	StepMessage,
	StepSettledEvent,
	WorkQueuePublisher,
} from '../queue';
import type { CancelExecutionService } from './cancel-execution.service';
import { countExpectedSettledSteps } from './completion';
import type { ErrorWorkflowStarter } from './error-workflow-starter';
import { isMissingExecution, type ExecutionRecord, type ExecutionStore } from './execution-store';
import {
	isLiveExecutionStatus,
	isSettledStatus,
	stepKeyId,
	type StepError,
	type StepKey,
	type StepKeyId,
	type StepSlots,
} from './execution.types';
import { exitSourcesInto, loadTerminalIterations } from './loop-ledger';
import { decideSuccessors, decisionKeys } from './settlement';
import { decideFailure } from './retry-policy';
import { refreshLiveStatusAndAnnounceWait, stepEventFields } from './step-events';
import { StepNotFoundError, type StepRecord, type StepStore } from './step-store';
import {
	collectSubExecutionResult,
	resumeAwaitingParent,
	terminalNodeIds,
} from './sub-execution-resume';
import { validateStepContext } from './validate-step-context';

/**
 * Handles the `step:settled` orchestration event: decides the fate of the
 * settled step's direct successors — queued when a live edge feeds them,
 * skipped when every input is settled dead (see the rules in `settlement.ts`)
 * — and records the execution's outcome once every step the execution owes has
 * settled. Skips are settlements too: each one is announced back onto the
 * orchestration queue, and handling it here decides the next hop, so a dead
 * region cascades through the event loop one settlement at a time.
 *
 * An event whose step and execution disagree is rejected before anything is
 * planned, leaving both executions untouched.
 */
export class StepSettledHandler {
	constructor(
		private readonly executionStore: ExecutionStore,
		private readonly stepStore: StepStore,
		private readonly stepQueue: WorkQueuePublisher<StepMessage>,
		private readonly orchestrationQueue: WorkQueuePublisher<OrchestrationMessage>,
		private readonly lifecycleEventPublisherFactory: LifecycleEventPublisherFactory,
		private readonly responseSender: ExecutionResponseSender,
		private readonly cancelExecution: CancelExecutionService,
		private readonly logger: EngineLogger,
		private readonly errorWorkflowStarter: ErrorWorkflowStarter,
		private readonly onRetryScheduled: () => void = () => {},
	) {}

	async handle(event: StepSettledEvent): Promise<void> {
		const [stepLoad, executionLoad] = await Promise.allSettled([
			this.stepStore.loadStep(event.stepId),
			this.executionStore.loadExecution(event.executionId),
		]);
		// Test the execution first: its deletion also deletes the step row.
		if (executionLoad.status === 'rejected') {
			if (isMissingExecution(executionLoad.reason, event.executionId)) {
				if (stepLoad.status === 'rejected') {
					if (stepLoad.reason instanceof StepNotFoundError) return;
					throw stepLoad.reason;
				}
				// A step of another execution means a wrong message, which must still fail.
				if (stepLoad.value.executionId === event.executionId) return;
			}
			throw executionLoad.reason;
		}
		if (stepLoad.status === 'rejected') {
			// A deletion that commits between the two reads removes the step row after the
			// execution was read.
			if (
				stepLoad.reason instanceof StepNotFoundError &&
				(await this.executionIsGone(event.executionId))
			) {
				return;
			}
			throw stepLoad.reason;
		}
		const step = stepLoad.value;
		const execution = executionLoad.value;
		const node = validateStepContext(step, execution);

		await this.advanceExecution(execution, step, node);

		// We acknowledge the settled step once its successors have been planned.
		// Not awaited, so the next message does not wait for this write.
		void this.stepStore.acknowledgeSettledStep(step.id).catch((error: unknown) => {
			this.logger.warn('Acknowledgement of a settled step failed', {
				executionId: execution.id,
				stepId: step.id,
				error,
			});
		});
	}

	/** Applies the consequences of the settled step to its execution. */
	private async advanceExecution(
		execution: ExecutionRecord,
		settled: StepRecord,
		node: GraphNode,
	): Promise<void> {
		let step = settled;
		if (step.status === 'failed') {
			const continued = await this.handleFailure(execution, step, node);
			if (!continued) return;
			step = continued;
		}

		// A `waiting` execution is live, and this settlement may be what lets it
		// move on, so only an ended one stops here.
		if (!isLiveExecutionStatus(execution.status)) return;

		// A failure elsewhere whose settled event is still queued does not stop
		// this step's successors. The execution row is the only record of a
		// failure, and the failure's own handler writes it.
		let queued = 0;
		if (step.status === 'completed' || step.status === 'skipped') {
			queued = await this.planSuccessors(execution, step);
		}

		// If we've queued steps, we know the execution isn't done yet, so we
		// definitely don't need to mark it finished.
		if (queued === 0) await this.finishExecutionIfDone(execution, step, node);

		// If this call just finished the execution, it is no longer live, and the
		// refresh leaves it alone.
		await refreshLiveStatusAndAnnounceWait(
			this.executionStore,
			this.lifecycleEventPublisherFactory,
			execution,
		);
	}

	/**
	 * Applies the node's retry rules to a failed step. The step runs again
	 * after a wait, or the execution goes on past it, or its failure ends the
	 * whole execution, not just its branch (v1 parity).
	 *
	 * Returns the step completed when the execution goes on past it, so the
	 * caller handles it as any completed step.
	 */
	private async handleFailure(
		execution: ExecutionRecord,
		step: StepRecord,
		node: GraphNode,
	): Promise<StepRecord | undefined> {
		const decision = decideFailure(node, step);
		const live = isLiveExecutionStatus(execution.status);

		if (decision.kind === 'retry' && live) {
			const scheduled = await this.stepStore.scheduleRetry(step.id, step.attempt, {
				resumeAt: decision.resumeAt,
				retry: true,
			});
			if (scheduled) {
				this.onRetryScheduled();
				// A parallel branch can have moved the execution to `waiting`. A
				// retry wait can run, so the execution is `running` again.
				await refreshLiveStatusAndAnnounceWait(
					this.executionStore,
					this.lifecycleEventPublisherFactory,
					execution,
				);
				return undefined;
			}
			if (await this.otherHandlerDecided(step)) return undefined;
		}

		if (decision.kind === 'continue' && live) {
			if (await this.stepStore.continueStep(step.id, step.attempt)) {
				const outputs = step.outputs ?? [];
				this.lifecycleEventPublisherFactory.create(execution).publish({
					type: 'step:completed',
					...stepEventFields(step, node),
					outputs,
				});
				return { ...step, status: 'completed', outputs };
			}
			if (await this.otherHandlerDecided(step)) return undefined;
		}

		// Here, and not in the step worker, so a run that is retried announces no failure.
		this.lifecycleEventPublisherFactory.create(execution).publish({
			type: 'step:failed',
			...stepEventFields(step, node),
			error: step.error ?? { name: 'Error', message: `Step ${step.id} failed` },
		});
		await this.failExecution(execution, step, node);
		return undefined;
	}

	/**
	 * Whether another handler of this failure already decided it, which happens
	 * when reconciliation publishes the settled event again. Otherwise the
	 * execution ended in the meantime, and the step stays failed.
	 */
	private async otherHandlerDecided(step: StepRecord): Promise<boolean> {
		const current = await this.stepStore.loadStep(step.id);
		return current.status !== 'failed' || current.attempt !== step.attempt;
	}

	private async executionIsGone(executionId: string): Promise<boolean> {
		return await this.executionStore.loadExecution(executionId).then(
			() => false,
			(error: unknown) => isMissingExecution(error, executionId),
		);
	}

	private async failExecution(
		execution: ExecutionRecord,
		step: StepRecord,
		node: GraphNode,
	): Promise<void> {
		// Only the worker whose write won announces the outcome.
		const finished = await this.executionStore.finishExecution(execution.id, 'failed');
		await this.stepStore.cancelPendingSteps(execution.id);
		if (finished) {
			this.lifecycleEventPublisherFactory.create(execution).publish({
				type: 'execution:failed',
				executionId: execution.id,
				workflowId: execution.workflowId,
				at: finished.finishedAt.toISOString(),
			});
			this.announceEnd(execution, step, node, 'failed');
			if (execution.parent?.awaited) {
				const { executionStore, stepStore, stepQueue } = this;
				await resumeAwaitingParent({ executionStore, stepStore, stepQueue }, execution, {
					status: 'failed',
					error: await this.failureOf(execution),
				});
			}
			await this.cancelExecution.cancelSubExecutions(execution.id);
			// Last, and it never throws, so it cannot hold up the work above.
			await this.errorWorkflowStarter.startAfterFailure(execution.id);
		}
	}

	/**
	 * The error to report for a failed execution: the failed step that settled
	 * first, as the read path and the error workflow report it. Not the step
	 * that ended the run, because parallel branches can fail in any order.
	 */
	private async failureOf(execution: ExecutionRecord): Promise<StepError> {
		const [failed] = await this.stepStore.loadFailedGraphSteps(execution.id);
		return failed?.error ?? { name: 'Error', message: `Execution ${execution.id} failed` };
	}

	/** Plans the settled step's direct successors, returning how many were queued. */
	private async planSuccessors(execution: ExecutionRecord, step: StepRecord): Promise<number> {
		const loops = deriveLoops(execution.graph);
		// Only the candidates' own edges are resolved, so only the loops those
		// edges leave need their latest row read.
		const candidates = getSuccessorNodeIds(execution.graph, step.nodeId);
		const terminalIterations = await loadTerminalIterations(
			this.stepStore,
			execution.id,
			exitSourcesInto(execution.graph, loops, candidates),
		);
		const steps = await this.stepStore.loadGraphStepSummariesByKeys(
			execution.id,
			decisionKeys(execution.graph, loops, step, terminalIterations),
		);
		const { toQueue, toSeed, toSkip } = decideSuccessors(
			execution.graph,
			loops,
			step,
			steps,
			terminalIterations,
		);
		if (toQueue.length === 0 && toSeed.length === 0 && toSkip.length === 0) return 0;

		// Seeded steps had their outputs passed in at execution start, so we just
		// write them to the step store and announce completion rather than
		// enqueueing them to run.
		const seededOutputs = await this.executionStore.loadSeededOutputs(execution.id, toSeed);

		// One batch, so a settlement's consequence lands atomically and a fan-out
		// costs one round trip. A row another planner got to first isn't
		// returned, so it isn't announced twice either.
		// If we crash after creating the steps but before announcing them, the
		// reconciler re-announces them.
		const created = await this.stepStore.createGraphSteps(execution.id, [
			...toQueue.map((key) => ({ ...key, status: 'queued' as const })),
			...toSeed.map((key) => ({
				...key,
				status: 'completed' as const,
				outputs: seededOutputsFor(execution.id, key, seededOutputs),
			})),
			...toSkip.map((key) => ({ ...key, status: 'skipped' as const })),
		]);

		return await this.announceCreatedSteps(execution.id, created, new Set(toQueue.map(stepKeyId)));
	}

	/**
	 * Announces the created rows — `step:ready` for queued ones, `step:settled`
	 * for skips and seeded steps, which settle at birth — and returns how many
	 * were queued. Published only after the rows exist, so a consumer can always
	 * load them.
	 */
	private async announceCreatedSteps(
		executionId: string,
		created: Array<{ id: string } & StepKey>,
		queuedKeys: Set<StepKeyId>,
	): Promise<number> {
		let queued = 0;
		for (const { id: stepId, ...key } of created) {
			if (queuedKeys.has(stepKeyId(key))) {
				queued += 1;
				await this.stepQueue.publish({ type: 'step:ready', executionId, stepId });
			} else {
				await this.orchestrationQueue.publish({ type: 'step:settled', executionId, stepId });
			}
		}
		return queued;
	}

	/**
	 * Completes the execution once every step it owes is completed or skipped.
	 * Steps are unique per `(node, iteration)`, only exist for reachable nodes,
	 * and never leave those statuses, so the count comparison cannot pass early:
	 * in-flight events and unplanned successors both leave steps outstanding.
	 *
	 * A failed step never counts, so an execution with a failure cannot complete
	 * here. Only the handler of the failed step ends it, so settled events of one
	 * execution can run concurrently.
	 */
	private async finishExecutionIfDone(
		execution: ExecutionRecord,
		step: StepRecord,
		node: GraphNode,
	): Promise<void> {
		const reachable = this.reachableNodeIds(execution);
		const loops = deriveLoops(execution.graph);
		const terminalIterations = await loadTerminalIterations(
			this.stepStore,
			execution.id,
			// A loop the trigger cannot reach never receives rows, and the count below
			// leaves it out, so its tip is not worth asking for.
			loops
				.filter((loop) => reachable.has(loop.batchNodeId))
				.map((loop) => loop.batchNodeId),
		);
		const expected = countExpectedSettledSteps(loops, reachable, terminalIterations);
		// A loop still running owes an unknown number of steps, so there is nothing
		// to compare against yet.
		if (expected === undefined) return;

		const finishedSteps = await this.stepStore.countFinishedGraphSteps(execution.id);
		if (finishedSteps < expected) return;

		const finished = await this.executionStore.finishExecution(execution.id, 'completed');
		if (finished) {
			this.lifecycleEventPublisherFactory.create(execution).publish({
				type: 'execution:completed',
				executionId: execution.id,
				workflowId: execution.workflowId,
				at: finished.finishedAt.toISOString(),
			});
			this.announceEnd(execution, step, node, 'completed');
			if (execution.parent?.awaited) {
				const { executionStore, stepStore, stepQueue } = this;
				await resumeAwaitingParent({ executionStore, stepStore, stepQueue }, execution, {
					status: 'completed',
					result: collectSubExecutionResult(
						execution.graph,
						await this.stepStore.loadGraphStepsByNodeIds(
							execution.id,
							terminalNodeIds(execution.graph),
						),
					),
				});
			}
		}
	}

	/**
	 * Tells whoever started the execution that it is over.
	 *
	 * Only ever called where `finishExecution` won its CAS, so a run announces
	 * its end exactly once however many workers raced for it.
	 *
	 * `lastStep` is the step whose settling ended the run, reported as it is. A
	 * skip settles at birth and carries no outputs, so a caller that wants the
	 * step which produced data has to look further; the engine has no opinion on
	 * which step an answer should come from.
	 */
	private announceEnd(
		execution: ExecutionRecord,
		step: StepRecord,
		node: GraphNode,
		status: 'completed' | 'failed',
	): void {
		if (!isSettledStatus(step.status)) {
			// Steps never unsettle, and this runs only once a step has settled, so
			// this is a bug in the caller, not a state this step can reach.
			throw new UnexpectedError(
				`Step ${step.nodeId} announced its end from status '${step.status}'`,
			);
		}

		const { kind } = execution.responseExpectation;
		if (kind === 'none') return;

		this.responseSender.send({
			type: 'ended',
			executionId: execution.id,
			workflowId: execution.workflowId,
			status,
			lastStep: {
				nodeId: step.nodeId,
				nodeName: node.name,
				status: step.status,
				outputs: kind === 'runEnd' ? step.outputs : null,
				// Name and message only: the caller reports them, and the rest of the
				// error stays on the step row.
				error: step.error ? { name: step.error.name, message: step.error.message } : undefined,
			},
		});
	}

	private reachableNodeIds(execution: ExecutionRecord): Set<string> {
		const reachable = getTriggerReachableNodeIds(execution.graph);
		if (reachable.size === 0) {
			// The start boundary rejects triggerless graphs, so this execution
			// should never have been created.
			throw new UnexpectedError(`Execution ${execution.id} has no trigger node in its graph`);
		}
		return reachable;
	}
}

/**
 * The start boundary stores outputs for every pass of every node it marks, so
 * a marked node without outputs for a pass the run reaches is a bug, not a
 * node to run instead.
 */
function seededOutputsFor(
	executionId: string,
	key: StepKey,
	seededOutputs: Map<StepKeyId, StepSlots>,
): StepSlots {
	const outputs = seededOutputs.get(stepKeyId(key));
	if (outputs === undefined) {
		throw new UnexpectedError(
			`Execution ${executionId} marks node ${key.nodeId} as seeded but holds no outputs for iteration ${key.iteration}`,
		);
	}
	return outputs;
}
