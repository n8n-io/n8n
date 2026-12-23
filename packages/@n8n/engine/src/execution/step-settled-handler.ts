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
import type { ExecutionRecord, ExecutionStore } from './execution-store';
import {
	isLiveExecutionStatus,
	isSettledStatus,
	stepKeyId,
	type StepError,
	type StepKey,
	type StepKeyId,
	type StepSlots,
} from './execution.types';
import { loadStepAndExecution } from './load-step-and-execution';
import { exitSourcesInto, loadTerminalIterations } from './loop-ledger';
import { resumeAfterSettledRound } from './round-resume';
import { decideSuccessors, decisionKeys } from './settlement';
import type { RetryDecision } from './retry-decision';
import { continuesPastFailure, retryByNodePolicy } from './retry-policy';
import { refreshLiveStatusAndAnnounceWait, stepEventFields } from './step-events';
import type { StepRecord, StepStore } from './step-store';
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
 * settled. A settled spawned step instead wakes its declaring step when every
 * action of its round has settled, see `resumeAfterSettledRound`. Skips are
 * settlements too: each one is announced back onto the orchestration queue, and
 * handling it here decides the next hop, so a dead region cascades through the
 * event loop one settlement at a time.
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
		private readonly decideRetry: RetryDecision = retryByNodePolicy,
		private readonly onRetryScheduled: () => void = () => {},
	) {}

	async handle(event: StepSettledEvent): Promise<void> {
		const loaded = await loadStepAndExecution(this.executionStore, this.stepStore, event);
		if (!loaded) return;
		const { step, execution } = loaded;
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

	/**
	 * Applies the failure of a step, and returns the step that the orchestration
	 * plans the next steps from, or `undefined` when it plans none.
	 *
	 * - A failed graph step that runs again waits for its next run.
	 * - A failed graph step that the execution goes on past is completed, and
	 *   its successors are planned.
	 * - Otherwise the failure is announced: a failed spawned step goes to its
	 *   declaring step, and a failed graph step ends the whole execution, not
	 *   just its branch (v1 parity).
	 */
	private async handleFailedStep(
		execution: ExecutionRecord,
		step: StepRecord,
		node: GraphNode,
	): Promise<StepRecord | undefined> {
		if (step.kind === 'graph') {
			if (await this.runsAgain(execution, step, node)) return undefined;
			const continued = await this.goesOnPast(execution, step, node);
			if (continued === 'decided elsewhere') return undefined;
			if (continued) return continued;
		}
		this.announceFailure(execution, step, node);
		// TODO(CET-1298): let a failed spawned step end the execution when it is fatal.
		if (step.kind === 'spawned') return step;
		await this.failExecution(execution, step, node);
		return undefined;
	}

	/**
	 * Gives a failed step another run when `decideRetry` says so, and returns
	 * whether the step runs again.
	 */
	private async runsAgain(
		execution: ExecutionRecord,
		step: StepRecord,
		node: GraphNode,
	): Promise<boolean> {
		if (!isLiveExecutionStatus(execution.status)) return false;
		// The engine's own error repeats on the next run.
		if (step.error?.origin === 'engine') return false;
		// A new run would restart work that was stopped on purpose.
		const { resumeCause } = step;
		if (resumeCause?.kind === 'subExecution' && resumeCause.status === 'cancelled') return false;

		const resumeAt = this.decideRetry(node, step);
		if (resumeAt === undefined) return false;

		// TODO(CET-1494): retry a step that declared actions. A new run starts the
		// node from the beginning, but the rounds of the failed run stay on the
		// step, so engine v2 does not support it yet.
		if (await this.stepStore.hasRounds(step.id)) return false;

		const scheduled = await this.stepStore.scheduleRetry(step.id, step.attempt, {
			resumeAt,
			retry: true,
		});
		if (scheduled) {
			this.onRetryScheduled();
			// The step now waits, so the execution can be waiting too.
			await refreshLiveStatusAndAnnounceWait(
				this.executionStore,
				this.lifecycleEventPublisherFactory,
				execution,
			);
			return true;
		}
		return await this.otherHandlerDecided(step);
	}

	/**
	 * Completes a failed step that the execution goes on past, by
	 * `continuesPastFailure`. Returns the completed step, `false` when the
	 * execution does not go on past it, or `'decided elsewhere'` when another
	 * handler of this failure completed the step first.
	 */
	private async goesOnPast(
		execution: ExecutionRecord,
		step: StepRecord,
		node: GraphNode,
	): Promise<StepRecord | false | 'decided elsewhere'> {
		if (!isLiveExecutionStatus(execution.status)) return false;
		if (!continuesPastFailure(node.retryPolicy, step)) return false;

		if (!(await this.stepStore.continueStep(step.id, step.attempt))) {
			return (await this.otherHandlerDecided(step)) ? 'decided elsewhere' : false;
		}
		const continued: StepRecord = {
			...step,
			status: 'completed',
			outputs: step.outputs ?? [],
			error: step.error?.returnedOutputs ? null : step.error,
		};
		this.lifecycleEventPublisherFactory.create(execution).publish({
			type: 'step:completed',
			...stepEventFields(step, node),
			outputs: continued.outputs ?? [],
		});
		return continued;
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

	/** Applies the consequences of the settled step to its execution. */
	private async advanceExecution(
		execution: ExecutionRecord,
		settled: StepRecord,
		node: GraphNode,
	): Promise<void> {
		let step = settled;
		// The timeout sweep cancels the execution at its deadline, but a sweep can
		// be late. So a step that settles after the deadline cancels the execution
		// here, and no next step is planned. A failed step cancels it too: when the
		// sweep is on time, its cancel also wins over a failure that comes later,
		// so the end state does not depend on when the sweep runs. This also covers
		// a parent step that fails because its sub-execution was cancelled at the
		// same deadline.
		if (isLiveExecutionStatus(execution.status) && isPastDeadline(execution)) {
			if (step.status === 'failed') this.announceFailure(execution, step, node);
			await this.cancelExecution.cancel(execution.id);
			return;
		}

		if (step.status === 'failed') {
			const next = await this.handleFailedStep(execution, step, node);
			if (!next) return;
			step = next;
		}

		// A `waiting` execution is live, and this settlement may be what lets it
		// move on, so only an ended one stops here.
		if (!isLiveExecutionStatus(execution.status)) return;

		let queued = 0;
		if (step.kind === 'spawned') {
			const declaringStep = await this.stepStore.loadStep(step.declaringStepId);
			const { stepStore, stepQueue } = this;
			await resumeAfterSettledRound({ stepStore, stepQueue }, execution, declaringStep, step.round);
		} else if (step.status === 'completed' || step.status === 'skipped') {
			queued = await this.planSuccessors(execution, step);
		}

		// If we've queued steps, we know the execution isn't done yet, so we
		// definitely don't need to mark it finished.
		if (queued === 0 && step.kind === 'graph')
			await this.finishExecutionIfDone(execution, step, node);

		// If this call just finished the execution, it is no longer live, and the
		// refresh leaves it alone.
		await refreshLiveStatusAndAnnounceWait(
			this.executionStore,
			this.lifecycleEventPublisherFactory,
			execution,
		);
	}

	/**
	 * Announces a step failure.
	 *
	 * NOTE: in certain cases when two terminal branches finish concurrently, we
	 * may get a race in event publishing that results in events being dropped.
	 * We tolerate that for now, and plan to fix it in the event relay.
	 */
	private announceFailure(execution: ExecutionRecord, step: StepRecord, node: GraphNode): void {
		this.lifecycleEventPublisherFactory.create(execution).publish({
			type: 'step:failed',
			...stepEventFields(step, node),
			error: step.error ?? { name: 'Error', message: `The node "${node.name}" failed` },
			journalRef: { attempt: step.attempt },
		});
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
	 * This method does not end failed executions. That is handled by
	 * `failExecution`.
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
 * Whether the deadline of the execution is now or earlier, as the timeout sweep
 * tests it. The cancel records a finish time at or after the deadline, which is
 * what the read tests to report a timeout.
 */
function isPastDeadline(execution: ExecutionRecord): boolean {
	return execution.deadline !== null && execution.deadline.getTime() <= Date.now();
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
